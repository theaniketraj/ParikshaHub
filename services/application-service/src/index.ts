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
import { PrismaClient } from '../generated/prisma/index.js';
import { PrismaOutboxStore } from './outbox-store.js';
import { createApplicationRouter } from './routes.js';

const SERVICE_NAME = 'application-service';

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger(SERVICE_NAME, env.LOG_LEVEL);
  const prisma = new PrismaClient();
  await prisma.$connect();

  const rabbit = new RabbitMqClient(env.RABBITMQ_URL, logger);
  await rabbit.connect();

  // Consume payment.succeeded idempotently to confirm candidate application
  await rabbit.consume(
    {
      queueName: 'application-service.payment-events',
      routingKeys: ['payment.succeeded'],
      prefetch: 20,
    },
    async (event) => {
      if (event.eventType !== 'payment.succeeded') return;
      const payload = event.payload as { applicationId: string; purpose: string };
      if (payload.purpose !== 'EXAM_FEE') return;

      await prisma.$transaction(async (tx) => {
        const alreadyProcessed = await tx.processedEvent.findUnique({
          where: {
            eventId_consumerName: {
              eventId: event.eventId,
              consumerName: SERVICE_NAME,
            },
          },
        });
        if (alreadyProcessed) return;

        await tx.processedEvent.create({
          data: {
            eventId: event.eventId,
            consumerName: SERVICE_NAME,
          },
        });

        await tx.examApplication.updateMany({
          where: { id: payload.applicationId, paymentStatus: { not: 'PAID' } },
          data: { paymentStatus: 'PAID', status: 'CONFIRMED' },
        });
      });
    },
  );

  const outboxPublisher = new OutboxPublisher(new PrismaOutboxStore(prisma), rabbit, logger);
  outboxPublisher.start();

  const app = express();
  app.use(express.json());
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
    createApplicationRouter(prisma, {
      secret: env.JWT_SECRET,
      issuer: env.JWT_ISSUER,
      expiresIn: env.JWT_EXPIRES_IN,
    }),
  );

  app.use(createErrorHandlerMiddleware(logger));

  const port = env.PORT === 3000 ? 3001 : env.PORT;
  const server = app.listen(port, () => {
    logger.info({ port }, `${SERVICE_NAME} listening`);
  });

  const shutdown = async (): Promise<void> => {
    logger.info('Shutting down application-service');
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
