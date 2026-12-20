import { CreateBucketCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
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
import { createAssessmentRouter } from './routes.js';

const SERVICE_NAME = 'assessment-service';

async function ensureBucket(s3: S3Client, bucket: string): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

async function main(): Promise<void> {
  const env = loadEnv({
    MINIO_ENDPOINT: z.string().default('http://localhost:9000'),
    MINIO_ROOT_USER: z.string().default('parikshahub'),
    MINIO_ROOT_PASSWORD: z.string().default('parikshahub123'),
    ANSWER_SHEET_BUCKET: z.string().default('answer-sheets'),
    PAYMENT_SERVICE_URL: z.string().default('http://localhost:3002'),
  });

  const logger = createLogger(SERVICE_NAME, env.LOG_LEVEL);
  const prisma = new PrismaClient();
  await prisma.$connect();

  const s3 = new S3Client({
    endpoint: env.MINIO_ENDPOINT,
    region: 'us-east-1',
    credentials: {
      accessKeyId: env.MINIO_ROOT_USER,
      secretAccessKey: env.MINIO_ROOT_PASSWORD,
    },
    forcePathStyle: true,
  });
  await ensureBucket(s3, env.ANSWER_SHEET_BUCKET);

  const rabbit = new RabbitMqClient(env.RABBITMQ_URL, logger);
  await rabbit.connect();
  await rabbit.ensureQueueBinding({
    queueName: 'scoring.requested',
    routingKeys: ['scoring.requested'],
  });

  const outboxPublisher = new OutboxPublisher(new PrismaOutboxStore(prisma), rabbit, logger);
  outboxPublisher.start();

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
        name: 'rabbitmq',
        check: () => rabbit.isHealthy(),
      },
    ]),
  );

  app.use(
    '/api/v1',
    createAssessmentRouter(prisma, s3, {
      jwtSecret: env.JWT_SECRET,
      jwtIssuer: env.JWT_ISSUER,
      sheetBucket: env.ANSWER_SHEET_BUCKET,
      paymentServiceUrl: env.PAYMENT_SERVICE_URL,
    }),
  );

  app.use(createErrorHandlerMiddleware(logger));

  const port = env.PORT === 3000 ? 3004 : env.PORT;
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
