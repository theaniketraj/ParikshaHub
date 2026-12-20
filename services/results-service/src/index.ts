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
import { ControllableClock, SystemClock } from '@parikshahub/shared-types';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { PrismaClient } from '../generated/prisma/index.js';
import { PrismaOutboxStore } from './outbox-store.js';
import { activateRevisionAtomically, createResultsRouter } from './routes.js';

const SERVICE_NAME = 'results-service';

async function main(): Promise<void> {
  const env = loadEnv({
    ASSESSMENT_SERVICE_URL: z.string().default('http://localhost:3004'),
    USE_CONTROLLABLE_CLOCK: z.string().default('true'),
  });

  const logger = createLogger(SERVICE_NAME, env.LOG_LEVEL);
  const prisma = new PrismaClient();
  await prisma.$connect();

  const redis = new Redis(env.REDIS_URL);
  const rabbit = new RabbitMqClient(env.RABBITMQ_URL, logger);
  await rabbit.connect();

  const clock = env.USE_CONTROLLABLE_CLOCK === 'true' ? new ControllableClock() : new SystemClock();

  const outboxPublisher = new OutboxPublisher(new PrismaOutboxStore(prisma), rabbit, logger);
  outboxPublisher.start();

  // Periodic publication scheduler checking clock.now()
  const schedulerTimer = setInterval(() => {
    void (async () => {
      const due = await prisma.resultRevision.findMany({
        where: { status: 'SCHEDULED', scheduledPublishAt: { lte: clock.now() } },
        orderBy: { scheduledPublishAt: 'asc' },
      });
      for (const rev of due) {
        await activateRevisionAtomically(prisma, redis, rev.id, clock.now(), randomUUID());
      }
    })().catch((err) => logger.error({ err }, 'Publication scheduler tick failed'));
  }, 1000);

  const app = express();
  app.use(express.json({ limit: '15mb' }));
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
        name: 'redis',
        check: async () => (await redis.ping()) === 'PONG',
      },
      {
        name: 'rabbitmq',
        check: () => rabbit.isHealthy(),
      },
    ]),
  );

  app.use(
    '/api/v1',
    createResultsRouter(prisma, redis, clock, {
      jwtSecret: env.JWT_SECRET,
      jwtIssuer: env.JWT_ISSUER,
      assessmentServiceUrl: env.ASSESSMENT_SERVICE_URL,
    }),
  );

  app.use(createErrorHandlerMiddleware(logger));

  const port = env.PORT === 3000 ? 3005 : env.PORT;
  const server = app.listen(port, () => {
    logger.info({ port }, `${SERVICE_NAME} listening`);
  });

  const shutdown = async (): Promise<void> => {
    clearInterval(schedulerTimer);
    outboxPublisher.stop();
    server.close();
    await rabbit.close();
    await redis.quit();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
