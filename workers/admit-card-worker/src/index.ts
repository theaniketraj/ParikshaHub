import { createHmac, randomUUID } from 'node:crypto';
import { CreateBucketCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { RabbitMqClient, loadEnv } from '@parikshahub/configuration';
import { createLogger } from '@parikshahub/logging';
import { z } from 'zod';
import { PrismaClient } from '../../../services/exam-operations-service/generated/prisma/index.js';
import { buildAdmitCardPdfBuffer } from './pdf-generator.js';

const WORKER_NAME = 'admit-card-worker';

function signQrToken(admitCardId: string, candidateId: string, secret: string): string {
  const payload = `${admitCardId}.${candidateId}`;
  const sig = createHmac('sha256', secret).update(payload).digest('hex').slice(0, 24);
  return `${payload}.${sig}`;
}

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
    ADMIT_CARD_BUCKET: z.string().default('admit-cards'),
    QR_SIGNING_SECRET: z.string().default('parikshahub-qr-signing-secret-dev'),
    ARTIFICIAL_DELAY_MS: z.coerce.number().int().min(0).default(0),
  });

  const logger = createLogger(WORKER_NAME, env.LOG_LEVEL);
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
  await ensureBucket(s3, env.ADMIT_CARD_BUCKET);

  const rabbit = new RabbitMqClient(env.RABBITMQ_URL, logger);
  await rabbit.connect();

  await rabbit.consume(
    {
      queueName: 'admit-card.generate',
      routingKeys: ['admit_card.generate'],
      prefetch: 5,
      maxPriority: 10,
    },
    async (event) => {
      const payload = event.payload as {
        jobId?: string;
        candidateId: string;
        applicationId: string;
        allocationId?: string;
        reason?: string;
      };

      const alreadyProcessed = await prisma.processedEvent.findUnique({
        where: {
          eventId_consumerName: { eventId: event.eventId, consumerName: WORKER_NAME },
        },
      });
      if (alreadyProcessed) return;

      if (env.ARTIFICIAL_DELAY_MS > 0) {
        await new Promise((resolve) => setTimeout(resolve, env.ARTIFICIAL_DELAY_MS));
      }

      const allocation = await prisma.seatAllocation.findFirst({
        where: { candidateId: payload.candidateId, status: 'ACTIVE' },
        include: {
          centreShift: { include: { centre: true } },
        },
      });
      if (!allocation) {
        logger.warn({ candidateId: payload.candidateId }, 'No active allocation found; skipping admit card');
        return;
      }

      const latestCard = await prisma.admitCard.findFirst({
        where: { candidateId: payload.candidateId },
        orderBy: { version: 'desc' },
      });

      const nextVersion = (latestCard?.version ?? 0) + 1;
      const admitCardId = randomUUID();
      const qrToken = signQrToken(admitCardId, payload.candidateId, env.QR_SIGNING_SECRET);
      const objectKey = `${payload.candidateId}/v${nextVersion}-${admitCardId}.pdf`;

      const pdfBuffer = buildAdmitCardPdfBuffer({
        admitCardId,
        candidateId: payload.candidateId,
        centreCode: allocation.centreShift.centre.code,
        centreName: allocation.centreShift.centre.name,
        shiftCode: allocation.centreShift.shiftCode,
        examDate: allocation.centreShift.examDate,
        seatNumber: allocation.seatNumber,
        version: nextVersion,
        qrToken,
      });

      await s3.send(
        new PutObjectCommand({
          Bucket: env.ADMIT_CARD_BUCKET,
          Key: objectKey,
          Body: pdfBuffer,
          ContentType: 'application/pdf',
        }),
      );

      await prisma.$transaction(async (tx) => {
        const seen = await tx.processedEvent.findUnique({
          where: {
            eventId_consumerName: { eventId: event.eventId, consumerName: WORKER_NAME },
          },
        });
        if (seen) return;

        await tx.processedEvent.create({
          data: { eventId: event.eventId, consumerName: WORKER_NAME },
        });

        await tx.admitCard.updateMany({
          where: { candidateId: payload.candidateId, status: 'VALID' },
          data: { status: 'SUPERSEDED' },
        });

        await tx.admitCard.create({
          data: {
            id: admitCardId,
            candidateId: payload.candidateId,
            allocationId: allocation.id,
            version: nextVersion,
            status: 'VALID',
            objectKey,
            qrToken,
          },
        });

        if (payload.jobId) {
          const updatedJob = await tx.admitCardJob.update({
            where: { id: payload.jobId },
            data: { completedCount: { increment: 1 } },
          });
          if (updatedJob.completedCount >= updatedJob.totalCount) {
            await tx.admitCardJob.update({
              where: { id: payload.jobId },
              data: { status: 'COMPLETED' },
            });
          } else if (updatedJob.status === 'QUEUED') {
            await tx.admitCardJob.update({
              where: { id: payload.jobId },
              data: { status: 'RUNNING' },
            });
          }
        }

        await tx.outboxEvent.create({
          data: {
            eventId: randomUUID(),
            eventType: 'exam_ops.admit_card_generated',
            eventVersion: 1,
            routingKey: 'exam_ops.admit_card_generated',
            aggregateId: admitCardId,
            correlationId: event.correlationId,
            causationId: event.eventId,
            payload: {
              admitCardId,
              candidateId: payload.candidateId,
              version: nextVersion,
              objectKey,
            },
            occurredAt: new Date(),
          },
        });
      });

      logger.info({ candidateId: payload.candidateId, admitCardId, version: nextVersion }, 'Generated admit card');
    },
  );

  logger.info(`${WORKER_NAME} started and consuming admit-card.generate`);

  const shutdown = async (): Promise<void> => {
    await rabbit.close();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
