import { randomUUID } from 'node:crypto';
import { RabbitMqClient, loadEnv } from '@parikshahub/configuration';
import { createLogger } from '@parikshahub/logging';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { PrismaClient } from '../../../services/assessment-service/generated/prisma/index.js';

const WORKER_NAME = 'scoring-worker';

interface AnswerKeyQuestion {
  questionNumber: number;
  correctOptions: string[];
  isDropped: boolean;
}

function scoreSheet(responses: readonly string[], answerKey: readonly AnswerKeyQuestion[]) {
  const keyMap = new Map(answerKey.map((q) => [q.questionNumber, q]));
  let total = new Decimal(0);
  let correctCount = 0;
  let wrongCount = 0;
  let blankCount = 0;

  for (let i = 0; i < answerKey.length; i += 1) {
    const keyItem = keyMap.get(i + 1);
    if (!keyItem) continue;
    if (keyItem.isDropped) {
      total = total.plus(1);
      correctCount += 1;
      continue;
    }
    const resp = (responses[i] ?? '').trim().toUpperCase();
    if (resp === '') {
      blankCount += 1;
      continue;
    }
    if (keyItem.correctOptions.map((o) => o.trim().toUpperCase()).includes(resp)) {
      total = total.plus(1);
      correctCount += 1;
    } else {
      total = total.minus(new Decimal('0.25'));
      wrongCount += 1;
    }
  }

  return { rawMarks: total.toFixed(2), correctCount, wrongCount, blankCount };
}

async function main(): Promise<void> {
  const env = loadEnv({
    ARTIFICIAL_DELAY_MS: z.coerce.number().int().min(0).default(0),
  });
  const logger = createLogger(WORKER_NAME, env.LOG_LEVEL);
  const prisma = new PrismaClient();
  await prisma.$connect();

  const rabbit = new RabbitMqClient(env.RABBITMQ_URL, logger);
  await rabbit.connect();

  await rabbit.consume(
    {
      queueName: 'scoring.requested',
      routingKeys: ['scoring.requested'],
      prefetch: 1,
    },
    async (event) => {
      const payload = event.payload as {
        scoringRunId: string;
        examCycleId: string;
        shiftId: string;
        answerKeyVersionId: string;
      };

      const run = await prisma.scoringRun.findUnique({
        where: { id: payload.scoringRunId },
        include: { answerKeyVersion: true },
      });
      if (!run || run.status === 'COMPLETED') return;

      const sheets = await prisma.answerSheet.findMany({
        where: {
          shiftId: payload.shiftId,
          status: { in: ['READABLE', 'RESOLVED_VALID'] },
        },
        orderBy: { id: 'asc' },
      });

      const absentCandidates = new Set(
        (
          await prisma.attendanceRecord.findMany({
            where: { shiftId: payload.shiftId, status: 'ABSENT' },
            select: { candidateId: true },
          })
        ).map((a) => a.candidateId),
      );

      await prisma.scoringRun.update({
        where: { id: run.id },
        data: { status: 'RUNNING', totalSheets: sheets.length },
      });

      const answerKey = run.answerKeyVersion.questions as unknown as AnswerKeyQuestion[];
      let processed = 0;

      for (const sheet of sheets) {
        if (absentCandidates.has(sheet.candidateId)) {
          continue;
        }
        if (env.ARTIFICIAL_DELAY_MS > 0) {
          await new Promise((resolve) => setTimeout(resolve, env.ARTIFICIAL_DELAY_MS));
        }

        const existingScore = await prisma.candidateScore.findUnique({
          where: {
            scoringRunId_candidateId: {
              scoringRunId: run.id,
              candidateId: sheet.candidateId,
            },
          },
        });
        if (existingScore) {
          processed += 1;
          continue;
        }

        const calc = scoreSheet((sheet.responses as string[] | null) ?? [], answerKey);

        await prisma.$transaction(async (tx) => {
          await tx.candidateScore.updateMany({
            where: { candidateId: sheet.candidateId, shiftId: payload.shiftId, isCurrent: true },
            data: { isCurrent: false },
          });

          await tx.candidateScore.create({
            data: {
              scoringRunId: run.id,
              candidateId: sheet.candidateId,
              shiftId: payload.shiftId,
              answerKeyVersionId: run.answerKeyVersionId,
              rawMarks: calc.rawMarks,
              correctCount: calc.correctCount,
              wrongCount: calc.wrongCount,
              blankCount: calc.blankCount,
              isCurrent: true,
            },
          });

          await tx.scoringRun.update({
            where: { id: run.id },
            data: { processedSheets: { increment: 1 } },
          });
        });
        processed += 1;
      }

      const unresolvedCount = await prisma.answerSheet.count({
        where: {
          shiftId: payload.shiftId,
          status: { in: ['MANUAL_REVIEW', 'CORRUPT', 'ABSENT_FLAGGED'] },
        },
      });

      await prisma.$transaction(async (tx) => {
        await tx.scoringRun.update({
          where: { id: run.id },
          data: { status: 'COMPLETED' },
        });

        await tx.outboxEvent.create({
          data: {
            eventId: randomUUID(),
            eventType: 'assessment.scoring_completed',
            eventVersion: 1,
            routingKey: 'assessment.scoring_completed',
            aggregateId: run.id,
            correlationId: event.correlationId,
            causationId: event.eventId,
            payload: {
              scoringRunId: run.id,
              examCycleId: run.examCycleId,
              shiftId: run.shiftId,
              answerKeyVersionId: run.answerKeyVersionId,
              scoredCount: processed,
              unresolvedManualReviewCount: unresolvedCount,
            },
            occurredAt: new Date(),
          },
        });
      });

      logger.info({ scoringRunId: run.id, processed }, 'Completed scoring run');
    },
  );

  logger.info(`${WORKER_NAME} started and consuming scoring.requested`);

  const shutdown = async (): Promise<void> => {
    await rabbit.close();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
