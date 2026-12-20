import { createHmac, randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import { createAuthenticateMiddleware, requireRole } from '@parikshahub/configuration';
import { getCorrelationId } from '@parikshahub/logging';
import { NotFoundError } from '@parikshahub/shared-types';
import { z } from 'zod';
import { type PrismaClient } from '../generated/prisma/index.js';

const DispatchNotificationSchema = z.object({
  businessNotificationId: z.string().min(4),
  candidateId: z.string().uuid(),
  recipient: z.string().min(5),
  messageBody: z.string().min(1),
  preferredChannel: z.enum(['SMS', 'WHATSAPP']).default('SMS'),
});

const RegisterDeptSchema = z.object({
  code: z.string().min(2).max(40),
  name: z.string().min(2).max(120),
  webhookUrl: z.string().url(),
  hmacSecret: z.string().min(12),
});

const NotifyDeptSchema = z.object({
  departmentCode: z.string().min(2),
  eventType: z.string().min(1),
  payload: z.record(z.unknown()),
});

function sendSuccess<T>(res: Response, data: T, statusCode = 200): void {
  res.status(statusCode).json({
    success: true,
    data,
    correlationId: getCorrelationId() ?? 'unknown',
  });
}

export function signDepartmentBody(body: Record<string, unknown>, secret: string): string {
  return createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex');
}

export function createIntegrationRouter(
  prisma: PrismaClient,
  config: { jwtSecret: string; jwtIssuer: string; smsUrl: string; whatsappUrl: string },
): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(config.jwtSecret, config.jwtIssuer);

  router.post(
    '/notifications/dispatch',
    authenticate,
    requireRole('IT_OPERATOR', 'BOARD_ADMIN', 'CONTROLLER_OF_EXAMS'),
    async (req, res, next) => {
      try {
        const input = DispatchNotificationSchema.parse(req.body);

        // Enforce unique (businessNotificationId, channel) — no duplicate dispatch on same channel
        const existingPrimary = await prisma.notificationJob.findUnique({
          where: {
            businessNotificationId_channel: {
              businessNotificationId: input.businessNotificationId,
              channel: input.preferredChannel,
            },
          },
        });
        if (existingPrimary) {
          sendSuccess(res, { primary: existingPrimary, duplicate: true });
          return;
        }

        let primaryJob = await prisma.notificationJob.create({
          data: {
            businessNotificationId: input.businessNotificationId,
            candidateId: input.candidateId,
            channel: input.preferredChannel,
            recipient: input.recipient,
            messageBody: input.messageBody,
            status: 'PENDING',
          },
        });

        let needsFallback = false;

        if (input.preferredChannel === 'SMS') {
          try {
            const smsRes = await fetch(`${config.smsUrl}/api/sms/send`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                to: input.recipient,
                body: input.messageBody,
                businessId: input.businessNotificationId,
              }),
              signal: AbortSignal.timeout(2000),
            });

            if (smsRes.ok) {
              const smsJson = (await smsRes.json()) as { messageId: string };
              // Check vendor delivery status to detect silent 2% loss
              const statusRes = await fetch(`${config.smsUrl}/api/sms/status/${smsJson.messageId}`);
              const statusJson = (await statusRes.json()) as { status: 'DELIVERED' | 'UNKNOWN' };

              if (statusJson.status === 'DELIVERED') {
                primaryJob = await prisma.notificationJob.update({
                  where: { id: primaryJob.id },
                  data: { status: 'DELIVERED', providerMessageId: smsJson.messageId, attempts: 1 },
                });
              } else {
                needsFallback = true;
                primaryJob = await prisma.notificationJob.update({
                  where: { id: primaryJob.id },
                  data: { status: 'FALLBACK_REQUIRED', providerMessageId: smsJson.messageId, attempts: 1 },
                });
              }
            } else {
              needsFallback = true;
              primaryJob = await prisma.notificationJob.update({
                where: { id: primaryJob.id },
                data: { status: 'FALLBACK_REQUIRED', attempts: 1 },
              });
            }
          } catch {
            needsFallback = true;
            primaryJob = await prisma.notificationJob.update({
              where: { id: primaryJob.id },
              data: { status: 'FALLBACK_REQUIRED', attempts: 1 },
            });
          }
        }

        let fallbackJob = null;
        if (needsFallback || input.preferredChannel === 'WHATSAPP') {
          const existingWa = await prisma.notificationJob.findUnique({
            where: {
              businessNotificationId_channel: {
                businessNotificationId: input.businessNotificationId,
                channel: 'WHATSAPP',
              },
            },
          });

          if (!existingWa) {
            const waRes = await fetch(`${config.whatsappUrl}/api/whatsapp/send`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                to: input.recipient,
                body: input.messageBody,
                businessId: input.businessNotificationId,
              }),
            });
            const waJson = (await waRes.json()) as { messageId: string };
            await new Promise((resolve) => setTimeout(resolve, 60));
            const stRes = await fetch(`${config.whatsappUrl}/api/whatsapp/status/${waJson.messageId}`);
            const stJson = (await stRes.json()) as { status: 'ACCEPTED' | 'DELIVERED' };

            fallbackJob = await prisma.notificationJob.create({
              data: {
                businessNotificationId: input.businessNotificationId,
                candidateId: input.candidateId,
                channel: 'WHATSAPP',
                recipient: input.recipient,
                messageBody: input.messageBody,
                status: stJson.status,
                providerMessageId: waJson.messageId,
                attempts: 1,
              },
            });
          } else {
            fallbackJob = existingWa;
          }
        }

        sendSuccess(res, { primary: primaryJob, fallback: fallbackJob }, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/notifications', authenticate, async (_req, res, next) => {
    try {
      const items = await prisma.notificationJob.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      sendSuccess(res, { items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/departments', authenticate, async (_req, res, next) => {
    try {
      const items = await prisma.departmentEndpoint.findMany({
        include: { deliveries: { orderBy: { sequenceNumber: 'desc' }, take: 10 } },
        orderBy: { code: 'asc' },
      });
      sendSuccess(res, { items });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/departments/register',
    authenticate,
    requireRole('IT_OPERATOR', 'BOARD_ADMIN'),
    async (req, res, next) => {
      try {
        const input = RegisterDeptSchema.parse(req.body);
        const dept = await prisma.departmentEndpoint.upsert({
          where: { code: input.code },
          update: { name: input.name, webhookUrl: input.webhookUrl, hmacSecret: input.hmacSecret },
          create: {
            code: input.code,
            name: input.name,
            webhookUrl: input.webhookUrl,
            hmacSecret: input.hmacSecret,
          },
        });
        sendSuccess(res, dept, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/departments/notify',
    authenticate,
    requireRole('IT_OPERATOR', 'BOARD_ADMIN', 'CONTROLLER_OF_EXAMS'),
    async (req, res, next) => {
      try {
        const input = NotifyDeptSchema.parse(req.body);
        const dept = await prisma.departmentEndpoint.findUnique({ where: { code: input.departmentCode } });
        if (!dept) throw new NotFoundError('DepartmentEndpoint', input.departmentCode);

        const messageId = randomUUID();
        const delivery = await prisma.$transaction(async (tx) => {
          const updatedDept = await tx.departmentEndpoint.update({
            where: { id: dept.id },
            data: { lastSequenceNumber: { increment: 1 } },
          });
          const seq = updatedDept.lastSequenceNumber;
          const bodyToSign = {
            messageId,
            sequenceNumber: seq,
            eventType: input.eventType,
            payload: input.payload,
          };
          const signature = signDepartmentBody(bodyToSign, dept.hmacSecret);

          return tx.departmentDelivery.create({
            data: {
              departmentId: dept.id,
              messageId,
              sequenceNumber: seq,
              eventType: input.eventType,
              payload: input.payload as object,
              signature,
              status: 'PENDING',
            },
          });
        });

        let finalStatus = 'FAILED';
        try {
          const whRes = await fetch(dept.webhookUrl, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-parikshahub-signature': delivery.signature,
            },
            body: JSON.stringify({
              messageId: delivery.messageId,
              sequenceNumber: delivery.sequenceNumber,
              eventType: delivery.eventType,
              payload: delivery.payload,
            }),
            signal: AbortSignal.timeout(2000),
          });
          if (whRes.ok) {
            finalStatus = 'ACKNOWLEDGED';
          }
        } catch {
          finalStatus = 'FAILED';
        }

        const updated = await prisma.departmentDelivery.update({
          where: { id: delivery.id },
          data: {
            status: finalStatus,
            attempts: { increment: 1 },
            ...(finalStatus === 'ACKNOWLEDGED' ? { acknowledgedAt: new Date() } : {}),
          },
        });

        sendSuccess(res, updated, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/departments/:code/replay',
    authenticate,
    requireRole('IT_OPERATOR', 'BOARD_ADMIN', 'RECRUITING_DEPARTMENT'),
    async (req, res, next) => {
      try {
        const code = String(req.params['code']);
        const dept = await prisma.departmentEndpoint.findUnique({ where: { code } });
        if (!dept) throw new NotFoundError('DepartmentEndpoint', code);

        const pending = await prisma.departmentDelivery.findMany({
          where: { departmentId: dept.id, status: { in: ['PENDING', 'FAILED'] } },
          orderBy: { sequenceNumber: 'asc' },
        });

        let acknowledgedCount = 0;
        for (const item of pending) {
          try {
            const whRes = await fetch(dept.webhookUrl, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-parikshahub-signature': item.signature,
              },
              body: JSON.stringify({
                messageId: item.messageId,
                sequenceNumber: item.sequenceNumber,
                eventType: item.eventType,
                payload: item.payload,
              }),
              signal: AbortSignal.timeout(2000),
            });
            if (whRes.ok) {
              await prisma.departmentDelivery.update({
                where: { id: item.id },
                data: { status: 'ACKNOWLEDGED', attempts: { increment: 1 }, acknowledgedAt: new Date() },
              });
              acknowledgedCount += 1;
            }
          } catch {
            // Leave FAILED for next replay
          }
        }

        sendSuccess(res, { replayedAttempted: pending.length, acknowledgedCount });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/departments/verify-signature', (req, res) => {
    const body = z
      .object({
        messageId: z.string().uuid(),
        sequenceNumber: z.number().int().positive(),
        eventType: z.string().min(1),
        payload: z.record(z.unknown()),
        signature: z.string().min(1),
        hmacSecret: z.string().min(1),
      })
      .parse(req.body);

    const expected = signDepartmentBody(
      {
        messageId: body.messageId,
        sequenceNumber: body.sequenceNumber,
        eventType: body.eventType,
        payload: body.payload,
      },
      body.hmacSecret,
    );
    sendSuccess(res, { valid: expected === body.signature });
  });

  return router;
}
