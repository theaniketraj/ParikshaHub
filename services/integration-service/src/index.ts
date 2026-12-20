import express from 'express';
import {
  RabbitMqClient,
  correlationIdMiddleware,
  createErrorHandlerMiddleware,
  createHealthRouter,
  loadEnv,
} from '@parikshahub/configuration';
import { createLogger } from '@parikshahub/logging';
import { z } from 'zod';
import { PrismaClient } from '../generated/prisma/index.js';
import { createIntegrationRouter } from './routes.js';

const SERVICE_NAME = 'integration-service';

async function main(): Promise<void> {
  const env = loadEnv({
    SMS_VENDOR_URL: z.string().default('http://localhost:4002'),
    WHATSAPP_VENDOR_URL: z.string().default('http://localhost:4003'),
  });

  const logger = createLogger(SERVICE_NAME, env.LOG_LEVEL);
  const prisma = new PrismaClient();
  await prisma.$connect();

  const rabbit = new RabbitMqClient(env.RABBITMQ_URL, logger);
  await rabbit.connect();

  await rabbit.consume(
    {
      queueName: 'integration-service.domain-events',
      routingKeys: ['results.published', 'exam_ops.centre_cancelled'],
      prefetch: 10,
    },
    async (event) => {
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
        logger.info({ eventType: event.eventType, aggregateId: event.aggregateId }, 'Recorded domain event for integration');
      });
    },
  );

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
    createIntegrationRouter(prisma, {
      jwtSecret: env.JWT_SECRET,
      jwtIssuer: env.JWT_ISSUER,
      smsUrl: env.SMS_VENDOR_URL,
      whatsappUrl: env.WHATSAPP_VENDOR_URL,
    }),
  );

  app.use(createErrorHandlerMiddleware(logger));

  const port = env.PORT === 3000 ? 3006 : env.PORT;
  const server = app.listen(port, () => {
    logger.info({ port }, `${SERVICE_NAME} listening`);
  });

  const shutdown = async (): Promise<void> => {
    server.close();
    await rabbit.close();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
