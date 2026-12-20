import { randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import {
  createAuthenticateMiddleware,
  requireRole,
  type AuthenticatedRequest,
} from '@parikshahub/configuration';
import { getCorrelationId } from '@parikshahub/logging';
import {
  BusinessRuleError,
  ControllableClock,
  NotFoundError,
  type Clock,
} from '@parikshahub/shared-types';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { type PrismaClient } from '../generated/prisma/index.js';
import { normaliseAndRankCandidates } from './normalisation-merit.js';

const PrepareRevisionSchema = z.object({
  examCycleId: z.string().uuid(),
  reason: z.string().min(3).max(300),
  scores: z
    .array(
      z.object({
        candidateId: z.string().uuid(),
        shiftId: z.string().uuid(),
        rawMarks: z.string(),
        wrongCount: z.number().int().nonnegative(),
        dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      }),
    )
    .min(1),
});

const ScheduleRevisionSchema = z.object({
  scheduledPublishAt: z.string().datetime(),
});

function sendSuccess<T>(res: Response, data: T, statusCode = 200): void {
  res.status(statusCode).json({
    success: true,
    data,
    correlationId: getCorrelationId() ?? 'unknown',
  });
}

export async function activateRevisionAtomically(
  prisma: PrismaClient,
  redis: Redis,
  revisionId: string,
  publishedAt: Date,
  correlationId: string,
): Promise<void> {
  const revision = await prisma.resultRevision.findUnique({
    where: { id: revisionId },
    include: { entries: true },
  });
  if (!revision || revision.status === 'PUBLISHED') return;

  const isCorrection = revision.revisionNumber > 1;

  await prisma.$transaction(async (tx) => {
    await tx.resultRevision.update({
      where: { id: revisionId },
      data: { status: 'PUBLISHED', publishedAt },
    });

    await tx.publicationState.upsert({
      where: { id: 'ACTIVE' },
      update: {
        activeRevisionId: revision.id,
        activeRevisionNumber: revision.revisionNumber,
        publishedAt,
      },
      create: {
        id: 'ACTIVE',
        activeRevisionId: revision.id,
        activeRevisionNumber: revision.revisionNumber,
        publishedAt,
      },
    });

    await tx.outboxEvent.create({
      data: {
        eventId: randomUUID(),
        eventType: 'results.published',
        eventVersion: 1,
        routingKey: 'results.published',
        aggregateId: revision.id,
        correlationId,
        payload: {
          revisionId: revision.id,
          revisionNumber: revision.revisionNumber,
          examCycleId: revision.examCycleId,
          publishedAt: publishedAt.toISOString(),
          affectedCandidateCount: revision.entries.length,
          isCorrection,
        },
        occurredAt: publishedAt,
      },
    });
  });

  // Warm Redis read model atomically after DB commit
  const pipeline = redis.pipeline();
  pipeline.set(
    'result:publication_state',
    JSON.stringify({
      activeRevisionId: revision.id,
      activeRevisionNumber: revision.revisionNumber,
      publishedAt: publishedAt.toISOString(),
    }),
  );
  for (const entry of revision.entries) {
    pipeline.set(
      `result:cand:${entry.candidateId}`,
      JSON.stringify({
        candidateId: entry.candidateId,
        revisionNumber: entry.revisionNumber,
        rawMarks: entry.rawMarks,
        normalisedMarks: entry.normalisedMarks,
        wrongCount: entry.wrongCount,
        meritRank: entry.meritRank,
        previousMarks: entry.previousMarks,
        publishedAt: publishedAt.toISOString(),
      }),
      'EX',
      86_400,
    );
  }
  await pipeline.exec();
}

export function createResultsRouter(
  prisma: PrismaClient,
  redis: Redis,
  clock: Clock,
  config: { jwtSecret: string; jwtIssuer: string; assessmentServiceUrl: string },
): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(config.jwtSecret, config.jwtIssuer);

  router.post(
    '/results/revisions/prepare',
    authenticate,
    requireRole('CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const input = PrepareRevisionSchema.parse(req.body);
        const latest = await prisma.resultRevision.findFirst({
          where: { examCycleId: input.examCycleId },
          orderBy: { revisionNumber: 'desc' },
        });
        const nextRevisionNumber = (latest?.revisionNumber ?? 0) + 1;

        const prevEntriesMap = new Map<string, string>();
        if (latest) {
          const prevEntries = await prisma.candidateResultReadModel.findMany({
            where: { revisionId: latest.id },
            select: { candidateId: true, normalisedMarks: true },
          });
          for (const e of prevEntries) {
            prevEntriesMap.set(e.candidateId, e.normalisedMarks);
          }
        }

        const report = normaliseAndRankCandidates(input.scores);

        const created = await prisma.$transaction(async (tx) => {
          const rev = await tx.resultRevision.create({
            data: {
              examCycleId: input.examCycleId,
              revisionNumber: nextRevisionNumber,
              reason: input.reason,
              status: 'PREPARED',
              calculationMeta: {
                overallMean: report.overallMean,
                overallStdDev: report.overallStdDev,
                shiftStats: report.shiftStats,
              } as unknown as object,
              createdBy: req.principal!.userId,
            },
          });

          await tx.candidateResultReadModel.createMany({
            data: report.results.map((r) => ({
              revisionId: rev.id,
              revisionNumber: nextRevisionNumber,
              candidateId: r.candidateId,
              shiftId: r.shiftId,
              rawMarks: r.rawMarks,
              normalisedMarks: r.normalisedMarks,
              wrongCount: r.wrongCount,
              dateOfBirth: r.dateOfBirth,
              meritRank: r.meritRank,
              previousMarks: prevEntriesMap.get(r.candidateId) ?? null,
            })),
          });

          return rev;
        });

        sendSuccess(
          res,
          {
            revision: created,
            candidateCount: report.results.length,
            overallMean: report.overallMean,
            overallStdDev: report.overallStdDev,
          },
          201,
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/results/revisions/:id/schedule',
    authenticate,
    requireRole('CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req, res, next) => {
      try {
        const revisionId = String(req.params['id']);
        const input = ScheduleRevisionSchema.parse(req.body);

        // Enforce publication gate from assessment-service
        try {
          const gateRes = await fetch(`${config.assessmentServiceUrl}/api/v1/assessment/publication-gate`, {
            signal: AbortSignal.timeout(3000),
          });
          if (gateRes.ok) {
            const gateJson = (await gateRes.json()) as { data: { canPublish: boolean; unresolvedCount: number } };
            if (!gateJson.data.canPublish) {
              throw new BusinessRuleError('Publication gate blocked by unresolved manual review sheets', {
                unresolvedCount: gateJson.data.unresolvedCount,
              });
            }
          }
        } catch (err) {
          if (err instanceof BusinessRuleError) throw err;
        }

        const updated = await prisma.resultRevision.update({
          where: { id: revisionId },
          data: {
            status: 'SCHEDULED',
            scheduledPublishAt: new Date(input.scheduledPublishAt),
          },
        });
        sendSuccess(res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/results/revisions/:id/publish-now',
    authenticate,
    requireRole('CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req, res, next) => {
      try {
        const revisionId = String(req.params['id']);
        const correlationId = getCorrelationId() ?? randomUUID();

        // Enforce publication gate
        try {
          const gateRes = await fetch(`${config.assessmentServiceUrl}/api/v1/assessment/publication-gate`, {
            signal: AbortSignal.timeout(3000),
          });
          if (gateRes.ok) {
            const gateJson = (await gateRes.json()) as { data: { canPublish: boolean; unresolvedCount: number } };
            if (!gateJson.data.canPublish) {
              throw new BusinessRuleError('Publication gate blocked by unresolved manual review sheets', {
                unresolvedCount: gateJson.data.unresolvedCount,
              });
            }
          }
        } catch (err) {
          if (err instanceof BusinessRuleError) throw err;
        }

        await activateRevisionAtomically(prisma, redis, revisionId, clock.now(), correlationId);
        const rev = await prisma.resultRevision.findUnique({ where: { id: revisionId } });
        sendSuccess(res, rev);
      } catch (err) {
        next(err);
      }
    },
  );

  // Independent, Redis-backed read model lookup — never calls assessment-service or scoring-worker!
  router.get('/results/lookup/:candidateId', async (req, res, next) => {
    try {
      const candidateId = String(req.params['candidateId']);
      const cached = await redis.get(`result:cand:${candidateId}`);
      if (cached) {
        sendSuccess(res, { source: 'redis', result: JSON.parse(cached) });
        return;
      }

      const pubState = await prisma.publicationState.findUnique({ where: { id: 'ACTIVE' } });
      if (!pubState?.activeRevisionId || !pubState.publishedAt) {
        throw new NotFoundError('PublishedResult', candidateId);
      }
      if (clock.now().getTime() < pubState.publishedAt.getTime()) {
        throw new NotFoundError('PublishedResult', candidateId);
      }

      const entry = await prisma.candidateResultReadModel.findUnique({
        where: {
          revisionId_candidateId: {
            revisionId: pubState.activeRevisionId,
            candidateId,
          },
        },
      });
      if (!entry) {
        throw new NotFoundError('PublishedResult', candidateId);
      }

      const payload = {
        candidateId: entry.candidateId,
        revisionNumber: entry.revisionNumber,
        rawMarks: entry.rawMarks,
        normalisedMarks: entry.normalisedMarks,
        wrongCount: entry.wrongCount,
        meritRank: entry.meritRank,
        previousMarks: entry.previousMarks,
        publishedAt: pubState.publishedAt.toISOString(),
      };
      await redis.set(`result:cand:${candidateId}`, JSON.stringify(payload), 'EX', 86_400);
      sendSuccess(res, { source: 'postgres', result: payload });
    } catch (err) {
      next(err);
    }
  });

  router.get('/results/revisions', authenticate, async (_req, res, next) => {
    try {
      const [items, pubState] = await Promise.all([
        prisma.resultRevision.findMany({ orderBy: { revisionNumber: 'desc' }, take: 30 }),
        prisma.publicationState.findUnique({ where: { id: 'ACTIVE' } }),
      ]);
      sendSuccess(res, { items, publicationState: pubState });
    } catch (err) {
      next(err);
    }
  });

  router.get('/results/merit-list', async (req, res, next) => {
    try {
      const pubState = await prisma.publicationState.findUnique({ where: { id: 'ACTIVE' } });
      if (!pubState?.activeRevisionId) {
        sendSuccess(res, { items: [], revisionNumber: null });
        return;
      }
      const limit = Math.min(200, Math.max(1, Number(req.query['limit'] ?? 50)));
      const items = await prisma.candidateResultReadModel.findMany({
        where: { revisionId: pubState.activeRevisionId },
        orderBy: [{ meritRank: 'asc' }, { candidateId: 'asc' }],
        take: limit,
      });
      sendSuccess(res, { revisionNumber: pubState.activeRevisionNumber, items });
    } catch (err) {
      next(err);
    }
  });

  // Injectable clock control for deterministic Scenario 13 testing
  router.post('/internal/clock', async (req, res, next) => {
    try {
      if (!(clock instanceof ControllableClock)) {
        throw new BusinessRuleError('Clock is not controllable in this environment');
      }
      const body = z.object({ now: z.string().datetime() }).parse(req.body);
      clock.setNow(new Date(body.now));

      // Trigger scheduler tick immediately
      const dueRevisions = await prisma.resultRevision.findMany({
        where: {
          status: 'SCHEDULED',
          scheduledPublishAt: { lte: clock.now() },
        },
        orderBy: { scheduledPublishAt: 'asc' },
      });
      for (const rev of dueRevisions) {
        await activateRevisionAtomically(prisma, redis, rev.id, clock.now(), getCorrelationId() ?? randomUUID());
      }

      sendSuccess(res, { now: clock.now().toISOString(), activatedCount: dueRevisions.length });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
