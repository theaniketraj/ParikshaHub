import { createHmac, randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import {
  createAuthenticateMiddleware,
  requireRole,
  type AuthenticatedRequest,
} from '@parikshahub/configuration';
import { getCorrelationId } from '@parikshahub/logging';
import { AuthorizationError, NotFoundError } from '@parikshahub/shared-types';
import { z } from 'zod';
import { Prisma, type PrismaClient } from '../generated/prisma/index.js';
import {
  allocateCandidatesDeterministically,
  type AllocationCandidateInput,
  type AllocationSlotInput,
} from './allocation-engine.js';
import type { MinioObjectStore } from './minio-client.js';

const CreateDistrictSchema = z.object({
  code: z.string().min(2).max(20),
  name: z.string().min(2).max(100),
});

const CreateCentreSchema = z.object({
  code: z.string().min(2).max(20),
  name: z.string().min(2).max(150),
  districtCode: z.string().min(2).max(20),
  hasGroundFloor: z.boolean().default(false),
  supportsScribe: z.boolean().default(false),
  shifts: z
    .array(
      z.object({
        shiftCode: z.enum(['S1', 'S2', 'S3']),
        examDate: z.string().min(8),
        totalCapacity: z.number().int().positive(),
      }),
    )
    .min(1),
});

const RunAllocationSchema = z.object({
  examCycleId: z.string().uuid(),
  candidates: z
    .array(
      z.object({
        candidateId: z.string().uuid(),
        applicationId: z.string().uuid(),
        appliedAt: z.string().datetime(),
        districtPreferences: z.tuple([z.string(), z.string(), z.string()]),
        requiresGroundFloor: z.boolean().default(false),
        requiresScribe: z.boolean().default(false),
      }),
    )
    .min(1),
});

const GenerateBulkAdmitCardsSchema = z.object({
  examCycleId: z.string().uuid(),
  candidateIds: z.array(z.string().uuid()).optional(),
});

export function signQrToken(admitCardId: string, candidateId: string, secret: string): string {
  const payload = `${admitCardId}.${candidateId}`;
  const sig = createHmac('sha256', secret).update(payload).digest('hex').slice(0, 24);
  return `${payload}.${sig}`;
}

export function verifyQrTokenSignature(token: string, secret: string): { admitCardId: string; candidateId: string } | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [admitCardId, candidateId, sig] = parts;
  if (!admitCardId || !candidateId || !sig) return null;
  const expected = createHmac('sha256', secret).update(`${admitCardId}.${candidateId}`).digest('hex').slice(0, 24);
  return sig === expected ? { admitCardId, candidateId } : null;
}

function sendSuccess<T>(res: Response, data: T, statusCode = 200): void {
  res.status(statusCode).json({
    success: true,
    data,
    correlationId: getCorrelationId() ?? 'unknown',
  });
}

export function createExamOpsRouter(
  prisma: PrismaClient,
  minio: MinioObjectStore,
  config: { jwtSecret: string; jwtIssuer: string; qrSecret: string; admitCardBucket: string },
): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(config.jwtSecret, config.jwtIssuer);

  router.post(
    '/districts',
    authenticate,
    requireRole('CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req, res, next) => {
      try {
        const input = CreateDistrictSchema.parse(req.body);
        const district = await prisma.district.upsert({
          where: { code: input.code },
          update: { name: input.name },
          create: { code: input.code, name: input.name },
        });
        sendSuccess(res, district, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/districts', authenticate, async (_req, res, next) => {
    try {
      const items = await prisma.district.findMany({ orderBy: { code: 'asc' } });
      sendSuccess(res, { items });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/centres',
    authenticate,
    requireRole('CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req, res, next) => {
      try {
        const input = CreateCentreSchema.parse(req.body);
        const district = await prisma.district.findUnique({ where: { code: input.districtCode } });
        if (!district) {
          throw new NotFoundError('District', input.districtCode);
        }

        const centre = await prisma.examCentre.create({
          data: {
            code: input.code,
            name: input.name,
            districtId: district.id,
            hasGroundFloor: input.hasGroundFloor,
            supportsScribe: input.supportsScribe,
            shifts: {
              create: input.shifts.map((s) => ({
                shiftCode: s.shiftCode,
                examDate: s.examDate,
                totalCapacity: s.totalCapacity,
              })),
            },
          },
          include: { shifts: true },
        });

        sendSuccess(res, centre, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/centres', authenticate, async (_req, res, next) => {
    try {
      const items = await prisma.examCentre.findMany({
        include: { district: true, shifts: true },
        orderBy: { code: 'asc' },
      });
      sendSuccess(res, { items });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/allocations/run',
    authenticate,
    requireRole('CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req, res, next) => {
      try {
        const input = RunAllocationSchema.parse(req.body);
        const correlationId = getCorrelationId() ?? randomUUID();

        // Skip candidates who already hold an ACTIVE seat allocation so re-runs are idempotent
        const existingActive = await prisma.seatAllocation.findMany({
          where: {
            candidateId: { in: input.candidates.map((c) => c.candidateId) },
            status: 'ACTIVE',
          },
          select: { candidateId: true },
        });
        const alreadyAllocatedSet = new Set(existingActive.map((a) => a.candidateId));
        const pendingCandidates = input.candidates.filter((c) => !alreadyAllocatedSet.has(c.candidateId));

        if (pendingCandidates.length === 0) {
          sendSuccess(
            res,
            {
              runId: null,
              totalInput: input.candidates.length,
              alreadyAllocatedCount: alreadyAllocatedSet.size,
              allocatedCount: 0,
              unallocatedCount: 0,
              unallocatedCandidateIds: [],
            },
            201,
          );
          return;
        }

        const activeSlotsDb = await prisma.centreShiftCapacity.findMany({
          where: { centre: { status: 'ACTIVE' } },
          include: { centre: { include: { district: true } } },
        });

        const slots: AllocationSlotInput[] = activeSlotsDb.map((s) => ({
          centreShiftId: s.id,
          centreId: s.centreId,
          centreCode: s.centre.code,
          districtCode: s.centre.district.code,
          shiftCode: s.shiftCode,
          hasGroundFloor: s.centre.hasGroundFloor,
          supportsScribe: s.centre.supportsScribe,
          remainingCapacity: s.totalCapacity - s.allocatedCount,
          nextSeatSequenceStart: s.allocatedCount,
        }));

        const candidates: AllocationCandidateInput[] = pendingCandidates.map((c) => ({
          candidateId: c.candidateId,
          applicationId: c.applicationId,
          appliedAtMs: new Date(c.appliedAt).getTime(),
          districtPreferences: c.districtPreferences,
          requiresGroundFloor: c.requiresGroundFloor,
          requiresScribe: c.requiresScribe,
        }));

        const output = allocateCandidatesDeterministically(candidates, slots);
        const now = new Date();

        const run = await prisma.$transaction(async (tx) => {
          const createdRun = await tx.allocationRun.create({
            data: {
              examCycleId: input.examCycleId,
              status: 'COMPLETED',
              totalInput: candidates.length,
              allocatedCount: output.assignments.length,
              unallocated: output.unallocatedCandidateIds.length,
              inputSnapshot: { candidateCount: candidates.length, slotCount: slots.length },
            },
          });

          if (output.assignments.length > 0) {
            await tx.seatAllocation.createMany({
              data: output.assignments.map((a) => ({
                runId: createdRun.id,
                candidateId: a.candidateId,
                applicationId: a.applicationId,
                centreShiftId: a.centreShiftId,
                seatNumber: a.seatNumber,
                status: 'ACTIVE',
              })),
            });
          }

          for (const [centreShiftId, count] of output.slotAllocationsCount.entries()) {
            await tx.centreShiftCapacity.update({
              where: { id: centreShiftId },
              data: { allocatedCount: { increment: count } },
            });
          }

          for (const a of output.assignments) {
            await tx.outboxEvent.create({
              data: {
                eventId: randomUUID(),
                eventType: 'exam_ops.seat_allocated',
                eventVersion: 1,
                routingKey: 'exam_ops.seat_allocated',
                aggregateId: a.candidateId,
                correlationId,
                payload: {
                  allocationRunId: createdRun.id,
                  candidateId: a.candidateId,
                  applicationId: a.applicationId,
                  centreId: a.centreId,
                  shiftId: a.centreShiftId,
                  seatNumber: a.seatNumber,
                },
                occurredAt: now,
              },
            });
          }

          return createdRun;
        });

        sendSuccess(
          res,
          {
            runId: run.id,
            totalInput: run.totalInput,
            allocatedCount: run.allocatedCount,
            unallocatedCount: run.unallocated,
            unallocatedCandidateIds: output.unallocatedCandidateIds,
          },
          201,
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/centres/:id/cancel',
    authenticate,
    requireRole('CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const centreId = String(req.params['id']);
        const body = z.object({ reason: z.string().min(3) }).parse(req.body);
        const correlationId = getCorrelationId() ?? randomUUID();
        const now = new Date();

        const centre = await prisma.examCentre.findUnique({
          where: { id: centreId },
          include: { district: true, shifts: true },
        });
        if (!centre) {
          throw new NotFoundError('ExamCentre', centreId);
        }

        const result = await prisma.$transaction(async (tx) => {
          await tx.examCentre.update({
            where: { id: centreId },
            data: { status: 'CANCELLED' },
          });

          const affectedAllocations = await tx.seatAllocation.findMany({
            where: {
              status: 'ACTIVE',
              centreShift: { centreId },
            },
            include: { centreShift: true },
          });

          if (affectedAllocations.length === 0) {
            const audit = await tx.centreCancellationAudit.create({
              data: {
                centreId,
                reason: body.reason,
                affectedCount: 0,
                reallocatedCount: 0,
                unreallocatedCount: 0,
                cancelledByUserId: req.principal!.userId,
              },
            });
            return { audit, reallocated: [] };
          }

          // Mark only affected allocations as REALLOCATED
          await tx.seatAllocation.updateMany({
            where: { id: { in: affectedAllocations.map((a) => a.id) } },
            data: { status: 'REALLOCATED' },
          });

          // Supersede any existing VALID admit cards for affected candidates
          await tx.admitCard.updateMany({
            where: {
              candidateId: { in: affectedAllocations.map((a) => a.candidateId) },
              status: 'VALID',
            },
            data: { status: 'SUPERSEDED' },
          });

          const replacementSlotsDb = await tx.centreShiftCapacity.findMany({
            where: { centre: { status: 'ACTIVE', id: { not: centreId } } },
            include: { centre: { include: { district: true } } },
          });

          const slots: AllocationSlotInput[] = replacementSlotsDb.map((s) => ({
            centreShiftId: s.id,
            centreId: s.centreId,
            centreCode: s.centre.code,
            districtCode: s.centre.district.code,
            shiftCode: s.shiftCode,
            hasGroundFloor: s.centre.hasGroundFloor,
            supportsScribe: s.centre.supportsScribe,
            remainingCapacity: s.totalCapacity - s.allocatedCount,
            nextSeatSequenceStart: s.allocatedCount,
          }));

          const fallbackDistrict = centre.district.code;
          const allDistrictCodes = Array.from(new Set(slots.map((s) => s.districtCode)));
          const pref2 = allDistrictCodes.find((d) => d !== fallbackDistrict) ?? fallbackDistrict;
          const pref3 = allDistrictCodes.find((d) => d !== fallbackDistrict && d !== pref2) ?? pref2;

          const reallocateCandidates: AllocationCandidateInput[] = affectedAllocations.map((a) => ({
            candidateId: a.candidateId,
            applicationId: a.applicationId,
            appliedAtMs: a.createdAt.getTime(),
            districtPreferences: [fallbackDistrict, pref2, pref3],
            requiresGroundFloor: false,
            requiresScribe: false,
          }));

          const output = allocateCandidatesDeterministically(reallocateCandidates, slots);

          const reallocRun = await tx.allocationRun.create({
            data: {
              examCycleId: randomUUID(),
              status: 'COMPLETED',
              totalInput: reallocateCandidates.length,
              allocatedCount: output.assignments.length,
              unallocated: output.unallocatedCandidateIds.length,
              inputSnapshot: { cancelledCentreId: centreId, reason: body.reason },
            },
          });

          if (output.assignments.length > 0) {
            await tx.seatAllocation.createMany({
              data: output.assignments.map((a) => ({
                runId: reallocRun.id,
                candidateId: a.candidateId,
                applicationId: a.applicationId,
                centreShiftId: a.centreShiftId,
                seatNumber: a.seatNumber,
                status: 'ACTIVE',
              })),
            });
          }

          for (const [centreShiftId, count] of output.slotAllocationsCount.entries()) {
            await tx.centreShiftCapacity.update({
              where: { id: centreShiftId },
              data: { allocatedCount: { increment: count } },
            });
          }

          // Enqueue priority admit card regeneration for reallocated candidates
          for (const a of output.assignments) {
            await tx.outboxEvent.create({
              data: {
                eventId: randomUUID(),
                eventType: 'exam_ops.admit_card_requested',
                eventVersion: 1,
                routingKey: 'admit_card.generate',
                aggregateId: a.candidateId,
                correlationId,
                priority: 10,
                payload: {
                  candidateId: a.candidateId,
                  applicationId: a.applicationId,
                  reason: 'CENTRE_REALLOCATION',
                },
                occurredAt: now,
              },
            });
          }

          await tx.outboxEvent.create({
            data: {
              eventId: randomUUID(),
              eventType: 'exam_ops.centre_cancelled',
              eventVersion: 1,
              routingKey: 'exam_ops.centre_cancelled',
              aggregateId: centreId,
              correlationId,
              payload: {
                centreId,
                reason: body.reason,
                affectedCandidateIds: affectedAllocations.map((a) => a.candidateId),
                cancelledAt: now.toISOString(),
              },
              occurredAt: now,
            },
          });

          const audit = await tx.centreCancellationAudit.create({
            data: {
              centreId,
              reason: body.reason,
              affectedCount: affectedAllocations.length,
              reallocatedCount: output.assignments.length,
              unreallocatedCount: output.unallocatedCandidateIds.length,
              cancelledByUserId: req.principal!.userId,
            },
          });

          return { audit, reallocated: output.assignments };
        });

        sendSuccess(res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admit-cards/generate-bulk',
    authenticate,
    requireRole('CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req, res, next) => {
      try {
        const input = GenerateBulkAdmitCardsSchema.parse(req.body);
        const correlationId = getCorrelationId() ?? randomUUID();
        const now = new Date();

        const activeAllocations = await prisma.seatAllocation.findMany({
          where: {
            status: 'ACTIVE',
            ...(input.candidateIds ? { candidateId: { in: input.candidateIds } } : {}),
          },
          orderBy: { candidateId: 'asc' },
        });

        const job = await prisma.$transaction(async (tx) => {
          const createdJob = await tx.admitCardJob.create({
            data: {
              examCycleId: input.examCycleId,
              totalCount: activeAllocations.length,
              status: activeAllocations.length === 0 ? 'COMPLETED' : 'QUEUED',
            },
          });

          for (const alloc of activeAllocations) {
            await tx.outboxEvent.create({
              data: {
                eventId: randomUUID(),
                eventType: 'exam_ops.admit_card_requested',
                eventVersion: 1,
                routingKey: 'admit_card.generate',
                aggregateId: alloc.candidateId,
                correlationId,
                priority: 1,
                payload: {
                  jobId: createdJob.id,
                  candidateId: alloc.candidateId,
                  applicationId: alloc.applicationId,
                  allocationId: alloc.id,
                  reason: 'BULK_GENERATION',
                },
                occurredAt: now,
              },
            });
          }

          return createdJob;
        });

        sendSuccess(res, job, 202);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/admit-cards/jobs/:jobId', authenticate, async (req, res, next) => {
    try {
      const jobId = String(req.params['jobId']);
      const job = await prisma.admitCardJob.findUnique({ where: { id: jobId } });
      if (!job) {
        throw new NotFoundError('AdmitCardJob', jobId);
      }
      sendSuccess(res, job);
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/admit-cards/jobs',
    authenticate,
    requireRole('CONTROLLER_OF_EXAMS', 'BOARD_ADMIN', 'IT_OPERATOR'),
    async (_req, res, next) => {
      try {
        const items = await prisma.admitCardJob.findMany({
          orderBy: { createdAt: 'desc' },
          take: 30,
        });
        sendSuccess(res, { items });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admit-cards/regenerate/:candidateId',
    authenticate,
    requireRole('CONTROLLER_OF_EXAMS', 'BOARD_ADMIN', 'CANDIDATE_HELPDESK'),
    async (req, res, next) => {
      try {
        const candidateId = String(req.params['candidateId']);
        const alloc = await prisma.seatAllocation.findFirst({
          where: { candidateId, status: 'ACTIVE' },
        });
        if (!alloc) throw new NotFoundError('ActiveSeatAllocation', candidateId);

        const correlationId = getCorrelationId() ?? randomUUID();
        const outbox = await prisma.outboxEvent.create({
          data: {
            eventId: randomUUID(),
            eventType: 'exam_ops.admit_card_requested',
            eventVersion: 1,
            routingKey: 'admit_card.generate',
            aggregateId: candidateId,
            correlationId,
            priority: 10,
            payload: {
              candidateId,
              applicationId: alloc.applicationId,
              allocationId: alloc.id,
              reason: 'ADMIN_PRIORITY_REGENERATION',
            },
            occurredAt: new Date(),
          },
        });
        sendSuccess(res, { queued: true, eventId: outbox.eventId, correlationId }, 202);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/allocations/runs',
    authenticate,
    requireRole('CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (_req, res, next) => {
      try {
        const items = await prisma.allocationRun.findMany({
          orderBy: { createdAt: 'desc' },
          take: 30,
        });
        sendSuccess(res, { items });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/allocations/my',
    authenticate,
    requireRole('CANDIDATE'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const candidateId = req.principal?.candidateId;
        if (!candidateId) throw new AuthorizationError('Candidate profile required');
        const allocation = await prisma.seatAllocation.findFirst({
          where: { candidateId, status: 'ACTIVE' },
          include: {
            centreShift: { include: { centre: { include: { district: true } } } },
          },
        });
        sendSuccess(res, { allocation });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/admit-cards/my',
    authenticate,
    requireRole('CANDIDATE'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const candidateId = req.principal?.candidateId;
        if (!candidateId) {
          throw new AuthorizationError('Candidate profile required');
        }

        const card = await prisma.admitCard.findFirst({
          where: { candidateId, status: 'VALID' },
          include: {
            allocation: {
              include: {
                centreShift: { include: { centre: { include: { district: true } } } },
              },
            },
          },
          orderBy: { version: 'desc' },
        });

        if (!card) {
          throw new NotFoundError('AdmitCard');
        }

        const downloadUrl = await minio.getSignedDownloadUrl(config.admitCardBucket, card.objectKey, 300);
        sendSuccess(res, {
          id: card.id,
          version: card.version,
          status: card.status,
          qrToken: card.qrToken,
          generatedAt: card.generatedAt,
          centreCode: card.allocation.centreShift.centre.code,
          centreName: card.allocation.centreShift.centre.name,
          shiftCode: card.allocation.centreShift.shiftCode,
          seatNumber: card.allocation.seatNumber,
          downloadUrl,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/admit-cards/my/pdf',
    authenticate,
    requireRole('CANDIDATE'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const candidateId = req.principal?.candidateId;
        if (!candidateId) throw new AuthorizationError('Candidate profile required');

        const card = await prisma.admitCard.findFirst({
          where: { candidateId, status: 'VALID' },
          orderBy: { version: 'desc' },
        });
        if (!card) throw new NotFoundError('AdmitCard');

        const pdfBuffer = await minio.getBuffer(config.admitCardBucket, card.objectKey);
        res.setHeader('content-type', 'application/pdf');
        res.setHeader('content-disposition', `inline; filename="admit-card-v${card.version}.pdf"`);
        res.status(200).send(pdfBuffer);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/admit-cards/verify', async (req, res, next) => {
    try {
      const token = String(req.query['token'] ?? '');
      const verified = verifyQrTokenSignature(token, config.qrSecret);
      if (!verified) {
        sendSuccess(res, { valid: false, reason: 'INVALID_SIGNATURE' });
        return;
      }

      const card = await prisma.admitCard.findUnique({
        where: { qrToken: token },
        include: {
          allocation: {
            include: { centreShift: { include: { centre: true } } },
          },
        },
      });

      if (card?.status !== 'VALID') {
        sendSuccess(res, {
          valid: false,
          status: card?.status ?? 'UNKNOWN',
          reason: 'CARD_NOT_VALID',
        });
        return;
      }

      // Return only non-PII verification metadata
      sendSuccess(res, {
        valid: true,
        status: card.status,
        version: card.version,
        centreCode: card.allocation.centreShift.centre.code,
        shiftCode: card.allocation.centreShift.shiftCode,
        examDate: card.allocation.centreShift.examDate,
      });
    } catch (err) {
      next(err);
    }
  });

  // Internal helper endpoint for admit-card-worker to query candidate's active allocation
  router.get('/allocations/candidate/:candidateId', async (req, res, next) => {
    try {
      const candidateId = String(req.params['candidateId']);
      const rows = await prisma.seatAllocation.findMany({
        where: { candidateId, status: 'ACTIVE' },
        include: {
          centreShift: { include: { centre: { include: { district: true } } } },
        },
      });
      sendSuccess(res, { items: rows });
    } catch (err) {
      next(err);
    }
  });

  // Ensure Prisma namespace is referenced cleanly if needed
  void Prisma;

  return router;
}
