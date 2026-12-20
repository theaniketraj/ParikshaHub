import { randomUUID } from 'node:crypto';
import express from 'express';
import {
  OutboxPublisher,
  RabbitMqClient,
  correlationIdMiddleware,
  createErrorHandlerMiddleware,
  createHealthRouter,
  loadEnv,
} from '@parikshahub/configuration';
import { createLogger } from '@parikshahub/logging';
import { z } from 'zod';
import { PrismaClient } from '../generated/prisma/index.js';
import { MinioObjectStore } from './minio-client.js';
import { PrismaOutboxStore } from './outbox-store.js';
import { createExamOpsRouter } from './routes.js';

const SERVICE_NAME = 'exam-operations-service';

async function ensureDbConstraints(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_seat_allocations_candidate_active
    ON seat_allocations (candidate_id)
    WHERE status = 'ACTIVE';
  `);
  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_admit_cards_candidate_valid
    ON admit_cards (candidate_id)
    WHERE status = 'VALID';
  `);
}

async function main(): Promise<void> {
  const env = loadEnv({
    MINIO_ENDPOINT: z.string().default('http://localhost:9000'),
    MINIO_ROOT_USER: z.string().default('parikshahub'),
    MINIO_ROOT_PASSWORD: z.string().default('parikshahub123'),
    ADMIT_CARD_BUCKET: z.string().default('admit-cards'),
    QR_SIGNING_SECRET: z.string().default('parikshahub-qr-signing-secret-dev'),
  });
  const logger = createLogger(SERVICE_NAME, env.LOG_LEVEL);
  const prisma = new PrismaClient();
  await prisma.$connect();
  await ensureDbConstraints(prisma);

  const minio = new MinioObjectStore({
    endpoint: env.MINIO_ENDPOINT,
    accessKey: env.MINIO_ROOT_USER,
    secretKey: env.MINIO_ROOT_PASSWORD,
  });
  await minio.ensureBucket(env.ADMIT_CARD_BUCKET);

  const rabbit = new RabbitMqClient(env.RABBITMQ_URL, logger);
  await rabbit.connect();
  await rabbit.ensureQueueBinding({
    queueName: 'admit-card.generate',
    routingKeys: ['admit_card.generate'],
    maxPriority: 10,
  });

  // Listen for photo updates and enqueue high-priority admit card reissue
  await rabbit.consume(
    {
      queueName: 'exam-operations-service.photo-updates',
      routingKeys: ['application.photo_updated'],
      prefetch: 10,
    },
    async (event) => {
      if (event.eventType !== 'application.photo_updated') return;
      const payload = event.payload as { candidateId: string; applicationId: string };

      await prisma.$transaction(async (tx) => {
        const seen = await tx.processedEvent.findUnique({
          where: {
            eventId_consumerName: { eventId: event.eventId, consumerName: SERVICE_NAME },
          },
        });
        if (seen) return;

        await tx.processedEvent.create({
          data: { eventId: event.eventId, consumerName: SERVICE_NAME },
        });

        const activeAllocation = await tx.seatAllocation.findFirst({
          where: { candidateId: payload.candidateId, status: 'ACTIVE' },
        });
        if (!activeAllocation) return;

        await tx.outboxEvent.create({
          data: {
            eventId: randomUUID(),
            eventType: 'exam_ops.admit_card_requested',
            eventVersion: 1,
            routingKey: 'admit_card.generate',
            aggregateId: payload.candidateId,
            correlationId: event.correlationId,
            causationId: event.eventId,
            priority: 10,
            payload: {
              candidateId: payload.candidateId,
              applicationId: payload.applicationId,
              allocationId: activeAllocation.id,
              reason: 'PHOTO_UPDATED',
            },
            occurredAt: new Date(),
          },
        });
      });
    },
  );

  const outboxPublisher = new OutboxPublisher(new PrismaOutboxStore(prisma), rabbit, logger);
  outboxPublisher.start();

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use(correlationIdMiddleware);

  app.use(
    createHealthRouter(SERVICE_NAME, [
      {
        name: 'postgres',
        check: async () => {
          await prisma.$queryRaw`SELECT 1`;
          return true;
        },
      },
      {
        name: 'rabbitmq',
        check: () => rabbit.isHealthy(),
      },
    ]),
  );

  app.use(
    '/api/v1',
    createExamOpsRouter(prisma, minio, {
      jwtSecret: env.JWT_SECRET,
      jwtIssuer: env.JWT_ISSUER,
      qrSecret: env.QR_SIGNING_SECRET,
      admitCardBucket: env.ADMIT_CARD_BUCKET,
    }),
  );

  app.use(createErrorHandlerMiddleware(logger));

  const port = env.PORT === 3000 ? 3003 : env.PORT;
  const server = app.listen(port, () => {
    logger.info({ port }, `${SERVICE_NAME} listening`);
  });

  const shutdown = async (): Promise<void> => {
    outboxPublisher.stop();
    server.close();
    await rabbit.close();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
