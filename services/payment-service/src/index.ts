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
import { PrismaOutboxStore } from './outbox-store.js';
import { createPaymentRouter } from './routes.js';

const SERVICE_NAME = 'payment-service';

async function ensurePartialUniqueIndexes(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_exam_fee_success
    ON payments (application_id)
    WHERE status = 'SUCCESS' AND purpose = 'EXAM_FEE';
  `);
}

async function main(): Promise<void> {
  const env = loadEnv({
    PAYMENT_GATEWAY_URL: z.string().default('http://localhost:4001'),
  });
  const logger = createLogger(SERVICE_NAME, env.LOG_LEVEL);
  const prisma = new PrismaClient();
  await prisma.$connect();
  await ensurePartialUniqueIndexes(prisma);

  const rabbit = new RabbitMqClient(env.RABBITMQ_URL, logger);
  await rabbit.connect();

  await rabbit.consume(
    {
      queueName: 'payment-service.assessment-events',
      routingKeys: ['assessment.answer_key_revised'],
      prefetch: 10,
    },
    async (event) => {
      if (event.eventType !== 'assessment.answer_key_revised') return;
      const payload = event.payload as {
        upheldObjections?: Array<{
          objectionId: string;
          paymentId: string;
          candidateId: string;
          amountInPaise: number;
        }>;
      };
      const objections = payload.upheldObjections ?? [];
      if (objections.length === 0) return;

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

        for (const obj of objections) {
          const existingRefund = await tx.refund.findUnique({
            where: { objectionId: obj.objectionId },
          });
          if (existingRefund) continue;

          const created = await tx.refund.create({
            data: {
              paymentId: obj.paymentId,
              objectionId: obj.objectionId,
              candidateId: obj.candidateId,
              amountInPaise: obj.amountInPaise,
              status: 'REFUNDED',
              gatewayRefundRef: `rfnd-${randomUUID().slice(0, 12)}`,
            },
          });

          await tx.payment.update({
            where: { id: obj.paymentId },
            data: { status: 'REFUNDED' },
          });

          await tx.financialLedgerEntry.create({
            data: {
              paymentId: obj.paymentId,
              eventType: 'OBJECTION_REFUND_COMPLETED',
              fromStatus: 'SUCCESS',
              toStatus: 'REFUNDED',
              amountInPaise: obj.amountInPaise,
              source: 'REFUND_WORKER',
              metadata: { objectionId: obj.objectionId, refundId: created.id },
            },
          });

          await tx.outboxEvent.create({
            data: {
              eventId: randomUUID(),
              eventType: 'payment.refund_completed',
              eventVersion: 1,
              routingKey: 'payment.refund_completed',
              aggregateId: created.id,
              correlationId: event.correlationId,
              causationId: event.eventId,
              payload: {
                refundId: created.id,
                objectionId: obj.objectionId,
                candidateId: obj.candidateId,
                amountInPaise: obj.amountInPaise,
                refundedAt: new Date().toISOString(),
              },
              occurredAt: new Date(),
            },
          });
        }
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
    createPaymentRouter(prisma, {
      jwtSecret: env.JWT_SECRET,
      jwtIssuer: env.JWT_ISSUER,
      gatewayUrl: env.PAYMENT_GATEWAY_URL,
    }),
  );

  app.use(createErrorHandlerMiddleware(logger));

  const port = env.PORT === 3000 ? 3002 : env.PORT;
  const server = app.listen(port, () => {
    logger.info({ port }, `${SERVICE_NAME} listening`);
  });

  const shutdown = async (): Promise<void> => {
    logger.info('Shutting down payment-service');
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
