import { createHash, randomUUID } from 'node:crypto';
import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { Router, type Response } from 'express';
import {
  createAuthenticateMiddleware,
  requireRole,
  type AuthenticatedRequest,
} from '@parikshahub/configuration';
import { getCorrelationId } from '@parikshahub/logging';
import { NotFoundError } from '@parikshahub/shared-types';
import { z } from 'zod';
import { type PrismaClient } from '../generated/prisma/index.js';
import { diffAnswerKeys, type AnswerKeyQuestion } from './scoring-engine.js';

const InitBatchSchema = z.object({
  batchKey: z.string().min(4).max(120),
  hubCode: z.string().min(2).max(40),
  examCycleId: z.string().uuid(),
  shiftId: z.string().uuid(),
  totalSheets: z.number().int().positive(),
});

const UploadSheetSchema = z.object({
  sheetKey: z.string().min(1).max(120),
  candidateId: z.string().uuid(),
  shiftId: z.string().uuid(),
  imageBase64: z.string().min(1),
  sha256Checksum: z.string().length(64),
  responses: z.array(z.string()).optional(),
});

const AttendanceBatchSchema = z.object({
  records: z
    .array(
      z.object({
        candidateId: z.string().uuid(),
        shiftId: z.string().uuid(),
        status: z.enum(['PRESENT', 'ABSENT']),
        sourceEventId: z.string().min(4),
        recordedAt: z.string().datetime(),
      }),
    )
    .min(1),
});

const ResolveManualReviewSchema = z.object({
  resolution: z.enum(['RESOLVED_VALID', 'RESOLVED_INVALID']),
  responses: z.array(z.string()).optional(),
});

const CreateAnswerKeySchema = z.object({
  examCycleId: z.string().uuid(),
  shiftId: z.string().uuid(),
  status: z.enum(['PROVISIONAL', 'REVISED']),
  questions: z
    .array(
      z.object({
        questionNumber: z.number().int().positive(),
        correctOptions: z.array(z.string().min(1)).min(1),
        isDropped: z.boolean().default(false),
      }),
    )
    .min(1),
});

const FileObjectionSchema = z.object({
  examCycleId: z.string().uuid(),
  shiftId: z.string().uuid(),
  questionNumber: z.number().int().positive(),
  paymentId: z.string().uuid(),
  claimText: z.string().min(5).max(1000),
});

const StartScoringRunSchema = z.object({
  examCycleId: z.string().uuid(),
  shiftId: z.string().uuid(),
  answerKeyVersionId: z.string().uuid(),
});

function isValidOmrImage(buf: Buffer): boolean {
  if (buf.length < 16) return false;
  const prefix = buf.subarray(0, 10).toString('utf8');
  // Accept synthetic OMR header or PNG/JPEG magic bytes
  if (prefix.startsWith('OMR-SHEET:')) return true;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  return false;
}

function sendSuccess<T>(res: Response, data: T, statusCode = 200): void {
  res.status(statusCode).json({
    success: true,
    data,
    correlationId: getCorrelationId() ?? 'unknown',
  });
}

export function createAssessmentRouter(
  prisma: PrismaClient,
  s3: S3Client,
  config: { jwtSecret: string; jwtIssuer: string; sheetBucket: string; paymentServiceUrl: string },
): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(config.jwtSecret, config.jwtIssuer);

  router.post(
    '/scan-batches/init',
    authenticate,
    requireRole('SCAN_HUB_OPERATOR', 'CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req, res, next) => {
      try {
        const input = InitBatchSchema.parse(req.body);
        const existing = await prisma.scanBatch.findUnique({
          where: { batchKey: input.batchKey },
          include: { sheets: { select: { sheetKey: true, status: true } } },
        });

        if (existing) {
          sendSuccess(res, {
            batch: existing,
            resumed: true,
            uploadedSheetKeys: existing.sheets.map((s) => s.sheetKey),
          });
          return;
        }

        const created = await prisma.scanBatch.create({
          data: {
            batchKey: input.batchKey,
            hubCode: input.hubCode,
            examCycleId: input.examCycleId,
            shiftId: input.shiftId,
            totalSheets: input.totalSheets,
            status: 'UPLOADING',
          },
        });

        sendSuccess(
          res,
          {
            batch: created,
            resumed: false,
            uploadedSheetKeys: [],
          },
          201,
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/scan-batches/:id/upload-sheet',
    authenticate,
    requireRole('SCAN_HUB_OPERATOR', 'CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req, res, next) => {
      try {
        const batchId = String(req.params['id']);
        const input = UploadSheetSchema.parse(req.body);

        const batch = await prisma.scanBatch.findUnique({ where: { id: batchId } });
        if (!batch) {
          throw new NotFoundError('ScanBatch', batchId);
        }

        const existingSheet = await prisma.answerSheet.findUnique({
          where: { batchId_sheetKey: { batchId, sheetKey: input.sheetKey } },
        });
        if (existingSheet) {
          sendSuccess(res, { sheet: existingSheet, duplicate: true });
          return;
        }

        const buf = Buffer.from(input.imageBase64, 'base64');
        const actualChecksum = createHash('sha256').update(buf).digest('hex');

        let status = 'READABLE';
        let failureReason: string | null = null;
        let objectKey: string | null = null;

        if (actualChecksum !== input.sha256Checksum) {
          status = 'CORRUPT';
          failureReason = 'SHA-256 checksum mismatch';
        } else if (!isValidOmrImage(buf)) {
          status = 'CORRUPT';
          failureReason = 'Corrupt or unrecognized OMR image payload';
        } else {
          objectKey = `${batch.shiftId}/${input.candidateId}-${input.sheetKey}.omr`;
          await s3.send(
            new PutObjectCommand({
              Bucket: config.sheetBucket,
              Key: objectKey,
              Body: buf,
              ContentType: 'application/octet-stream',
            }),
          );

          const attendance = await prisma.attendanceRecord.findUnique({
            where: {
              candidateId_shiftId: {
                candidateId: input.candidateId,
                shiftId: input.shiftId,
              },
            },
          });

          if (attendance?.status === 'ABSENT') {
            status = 'ABSENT_FLAGGED';
            failureReason = 'Answer sheet received for candidate marked ABSENT';
          } else if (!input.responses || input.responses.length === 0) {
            status = 'MANUAL_REVIEW';
            failureReason = 'OCR unreadable responses';
          }
        }

        const sheet = await prisma.answerSheet.create({
          data: {
            batchId,
            sheetKey: input.sheetKey,
            candidateId: input.candidateId,
            shiftId: input.shiftId,
            objectKey,
            sha256Checksum: actualChecksum,
            status,
            ...(input.responses ? { responses: input.responses } : {}),
            failureReason,
          },
        });

        sendSuccess(res, { sheet, duplicate: false, isolated: status === 'CORRUPT' }, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/scan-batches/:id/complete',
    authenticate,
    requireRole('SCAN_HUB_OPERATOR', 'CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req, res, next) => {
      try {
        const batchId = String(req.params['id']);
        const updated = await prisma.scanBatch.update({
          where: { id: batchId },
          data: { status: 'COMPLETED' },
        });
        sendSuccess(res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/attendance/batch',
    authenticate,
    requireRole('CONTROLLER_OF_EXAMS', 'BOARD_ADMIN', 'SCAN_HUB_OPERATOR'),
    async (req, res, next) => {
      try {
        const input = AttendanceBatchSchema.parse(req.body);
        let ingested = 0;
        let flaggedSheets = 0;

        for (const rec of input.records) {
          const seen = await prisma.attendanceRecord.findUnique({
            where: { sourceEventId: rec.sourceEventId },
          });
          if (seen) continue;

          await prisma.$transaction(async (tx) => {
            await tx.attendanceRecord.upsert({
              where: {
                candidateId_shiftId: {
                  candidateId: rec.candidateId,
                  shiftId: rec.shiftId,
                },
              },
              update: {
                status: rec.status,
                sourceEventId: rec.sourceEventId,
                recordedAt: new Date(rec.recordedAt),
              },
              create: {
                candidateId: rec.candidateId,
                shiftId: rec.shiftId,
                status: rec.status,
                sourceEventId: rec.sourceEventId,
                recordedAt: new Date(rec.recordedAt),
              },
            });

            if (rec.status === 'ABSENT') {
              const updated = await tx.answerSheet.updateMany({
                where: { candidateId: rec.candidateId, shiftId: rec.shiftId, status: 'READABLE' },
                data: {
                  status: 'ABSENT_FLAGGED',
                  failureReason: 'Late attendance reconciliation marked candidate ABSENT',
                },
              });
              flaggedSheets += updated.count;
            }
          });
          ingested += 1;
        }

        sendSuccess(res, { ingested, flaggedSheets });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/manual-review',
    authenticate,
    requireRole('SUBJECT_EXPERT', 'CONTROLLER_OF_EXAMS', 'BOARD_ADMIN', 'SCAN_HUB_OPERATOR'),
    async (_req, res, next) => {
      try {
        const items = await prisma.answerSheet.findMany({
          where: { status: { in: ['MANUAL_REVIEW', 'CORRUPT', 'ABSENT_FLAGGED'] } },
          orderBy: { createdAt: 'asc' },
          take: 100,
        });
        sendSuccess(res, { items });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/manual-review/:sheetId/resolve',
    authenticate,
    requireRole('SUBJECT_EXPERT', 'CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const sheetId = String(req.params['sheetId']);
        const input = ResolveManualReviewSchema.parse(req.body);
        const updated = await prisma.answerSheet.update({
          where: { id: sheetId },
          data: {
            status: input.resolution,
            ...(input.responses ? { responses: input.responses } : {}),
            resolvedByUserId: req.principal!.userId,
            resolvedAt: new Date(),
          },
        });
        sendSuccess(res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/assessment/publication-gate', async (_req, res, next) => {
    try {
      const unresolvedCount = await prisma.answerSheet.count({
        where: { status: { in: ['MANUAL_REVIEW', 'CORRUPT', 'ABSENT_FLAGGED'] } },
      });
      sendSuccess(res, {
        canPublish: unresolvedCount === 0,
        unresolvedCount,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/objections',
    authenticate,
    requireRole('CANDIDATE'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const input = FileObjectionSchema.parse(req.body);
        const objection = await prisma.answerKeyObjection.create({
          data: {
            candidateId: req.principal!.candidateId!,
            examCycleId: input.examCycleId,
            shiftId: input.shiftId,
            questionNumber: input.questionNumber,
            paymentId: input.paymentId,
            claimText: input.claimText,
          },
        });
        sendSuccess(res, objection, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/answer-keys',
    authenticate,
    requireRole('SUBJECT_EXPERT', 'CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const input = CreateAnswerKeySchema.parse(req.body);
        const correlationId = getCorrelationId() ?? randomUUID();
        const now = new Date();

        const latest = await prisma.answerKeyVersion.findFirst({
          where: { examCycleId: input.examCycleId, shiftId: input.shiftId },
          orderBy: { versionNumber: 'desc' },
        });
        const nextVersion = (latest?.versionNumber ?? 0) + 1;

        const created = await prisma.answerKeyVersion.create({
          data: {
            examCycleId: input.examCycleId,
            shiftId: input.shiftId,
            versionNumber: nextVersion,
            status: input.status,
            questions: input.questions,
            createdBy: req.principal!.userId,
          },
        });

        let affectedQuestions: number[] = [];
        let upheldObjections: Array<{ id: string; paymentId: string; candidateId: string }> = [];
        let scoringRunId: string | null = null;

        if (input.status === 'REVISED' && latest) {
          affectedQuestions = diffAnswerKeys(
            latest.questions as unknown as AnswerKeyQuestion[],
            input.questions,
          );

          if (affectedQuestions.length > 0) {
            const matching = await prisma.answerKeyObjection.findMany({
              where: {
                shiftId: input.shiftId,
                questionNumber: { in: affectedQuestions },
                status: 'SUBMITTED',
              },
            });

            if (matching.length > 0) {
              await prisma.answerKeyObjection.updateMany({
                where: { id: { in: matching.map((m) => m.id) } },
                data: { status: 'UPHELD' },
              });
              upheldObjections = matching.map((m) => ({
                id: m.id,
                paymentId: m.paymentId,
                candidateId: m.candidateId,
              }));
            }
          }

          const run = await prisma.$transaction(async (tx) => {
            const createdRun = await tx.scoringRun.create({
              data: {
                examCycleId: input.examCycleId,
                shiftId: input.shiftId,
                answerKeyVersionId: created.id,
                status: 'QUEUED',
              },
            });

            await tx.outboxEvent.create({
              data: {
                eventId: randomUUID(),
                eventType: 'assessment.answer_key_revised',
                eventVersion: 1,
                routingKey: 'assessment.answer_key_revised',
                aggregateId: created.id,
                correlationId,
                payload: {
                  examCycleId: input.examCycleId,
                  shiftId: input.shiftId,
                  answerKeyVersionId: created.id,
                  versionNumber: nextVersion,
                  affectedQuestionNumbers: affectedQuestions,
                  upheldObjectionIds: upheldObjections.map((o) => o.id),
                  upheldObjections: upheldObjections.map((o) => ({
                    objectionId: o.id,
                    paymentId: o.paymentId,
                    candidateId: o.candidateId,
                    amountInPaise: 10_000,
                  })),
                },
                occurredAt: now,
              },
            });

            await tx.outboxEvent.create({
              data: {
                eventId: randomUUID(),
                eventType: 'assessment.scoring_requested',
                eventVersion: 1,
                routingKey: 'scoring.requested',
                aggregateId: createdRun.id,
                correlationId,
                payload: {
                  scoringRunId: createdRun.id,
                  examCycleId: input.examCycleId,
                  shiftId: input.shiftId,
                  answerKeyVersionId: created.id,
                },
                occurredAt: now,
              },
            });

            return createdRun;
          });
          scoringRunId = run.id;
        }

        sendSuccess(
          res,
          {
            answerKey: created,
            affectedQuestions,
            upheldObjectionCount: upheldObjections.length,
            scoringRunId,
          },
          201,
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/scoring-runs',
    authenticate,
    requireRole('CONTROLLER_OF_EXAMS', 'BOARD_ADMIN', 'SUBJECT_EXPERT'),
    async (req, res, next) => {
      try {
        const input = StartScoringRunSchema.parse(req.body);
        const correlationId = getCorrelationId() ?? randomUUID();
        const now = new Date();

        const run = await prisma.$transaction(async (tx) => {
          const created = await tx.scoringRun.create({
            data: {
              examCycleId: input.examCycleId,
              shiftId: input.shiftId,
              answerKeyVersionId: input.answerKeyVersionId,
              status: 'QUEUED',
            },
          });

          await tx.outboxEvent.create({
            data: {
              eventId: randomUUID(),
              eventType: 'assessment.scoring_requested',
              eventVersion: 1,
              routingKey: 'scoring.requested',
              aggregateId: created.id,
              correlationId,
              payload: {
                scoringRunId: created.id,
                examCycleId: input.examCycleId,
                shiftId: input.shiftId,
                answerKeyVersionId: input.answerKeyVersionId,
              },
              occurredAt: now,
            },
          });

          return created;
        });

        sendSuccess(res, run, 202);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/scoring-runs/:id', authenticate, async (req, res, next) => {
    try {
      const id = String(req.params['id']);
      const run = await prisma.scoringRun.findUnique({ where: { id } });
      if (!run) throw new NotFoundError('ScoringRun', id);
      sendSuccess(res, run);
    } catch (err) {
      next(err);
    }
  });

  router.get('/scores/shift/:shiftId', async (req, res, next) => {
    try {
      const shiftId = String(req.params['shiftId']);
      const items = await prisma.candidateScore.findMany({
        where: { shiftId, isCurrent: true },
        orderBy: { candidateId: 'asc' },
      });
      sendSuccess(res, { items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/scan-batches', authenticate, async (_req, res, next) => {
    try {
      const items = await prisma.scanBatch.findMany({
        include: { sheets: { select: { id: true, status: true, candidateId: true, sheetKey: true } } },
        orderBy: { createdAt: 'desc' },
        take: 30,
      });
      sendSuccess(res, { items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/answer-keys', authenticate, async (_req, res, next) => {
    try {
      const items = await prisma.answerKeyVersion.findMany({
        orderBy: { createdAt: 'desc' },
        take: 30,
      });
      sendSuccess(res, { items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/objections', authenticate, async (req: AuthenticatedRequest, res, next) => {
    try {
      const where =
        req.principal?.role === 'CANDIDATE'
          ? { candidateId: req.principal.candidateId ?? '__none__' }
          : {};
      const items = await prisma.answerKeyObjection.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      sendSuccess(res, { items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/scoring-runs', authenticate, async (_req, res, next) => {
    try {
      const items = await prisma.scoringRun.findMany({
        include: { answerKeyVersion: { select: { versionNumber: true, status: true } } },
        orderBy: { createdAt: 'desc' },
        take: 30,
      });
      sendSuccess(res, { items });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
