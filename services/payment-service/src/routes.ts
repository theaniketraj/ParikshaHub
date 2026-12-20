import { randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import {
  createAuthenticateMiddleware,
  requireRole,
  type AuthenticatedRequest,
} from '@parikshahub/configuration';
import { getCorrelationId } from '@parikshahub/logging';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
} from '@parikshahub/shared-types';
import { z } from 'zod';
import { Prisma, type PrismaClient } from '../generated/prisma/index.js';
import {
  evaluateCallbackTransition,
  evaluateReconciliationTransition,
  type GatewayOutcome,
  type PaymentStatus,
} from './payment-state-machine.js';

const InitiatePaymentSchema = z.object({
  applicationId: z.string().uuid(),
  purpose: z.enum(['EXAM_FEE', 'OBJECTION_FEE']).default('EXAM_FEE'),
  objectionId: z.string().uuid().optional(),
  amountInPaise: z.number().int().positive(),
  idempotencyKey: z.string().min(8).max(128),
});

const CallbackSchema = z.object({
  paymentId: z.string().uuid(),
  gatewayRef: z.string().min(1),
  status: z.enum(['SUCCESS', 'FAILED']),
});

const ObjectionRefundSchema = z.object({
  paymentId: z.string().uuid(),
  objectionId: z.string().uuid(),
  candidateId: z.string().uuid(),
  amountInPaise: z.number().int().positive().default(10_000),
});

function sendSuccess<T>(res: Response, data: T, statusCode = 200): void {
  res.status(statusCode).json({
    success: true,
    data,
    correlationId: getCorrelationId() ?? 'unknown',
  });
}

export function createPaymentRouter(
  prisma: PrismaClient,
  config: { jwtSecret: string; jwtIssuer: string; gatewayUrl: string },
): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(config.jwtSecret, config.jwtIssuer);

  router.post(
    '/payments/initiate',
    authenticate,
    requireRole('CANDIDATE'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const input = InitiatePaymentSchema.parse(req.body);
        const candidateId = req.principal?.candidateId;
        if (!candidateId) {
          throw new AuthorizationError('Candidate profile required');
        }

        const existingByKey = await prisma.payment.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
        });
        if (existingByKey) {
          if (existingByKey.candidateId !== candidateId) {
            throw new AuthorizationError('Idempotency key belongs to another candidate');
          }
          sendSuccess(res, existingByKey, 200);
          return;
        }

        if (input.purpose === 'EXAM_FEE') {
          const alreadyPaid = await prisma.payment.findFirst({
            where: {
              applicationId: input.applicationId,
              purpose: 'EXAM_FEE',
              status: 'SUCCESS',
            },
          });
          if (alreadyPaid) {
            throw new ConflictError('Examination fee has already been paid for this application');
          }
        }

        const payment = await prisma.$transaction(async (tx) => {
          const created = await tx.payment.create({
            data: {
              applicationId: input.applicationId,
              candidateId,
              objectionId: input.objectionId ?? null,
              purpose: input.purpose,
              amountInPaise: input.amountInPaise,
              status: 'INITIATED',
              idempotencyKey: input.idempotencyKey,
            },
          });

          await tx.financialLedgerEntry.create({
            data: {
              paymentId: created.id,
              eventType: 'PAYMENT_INITIATED',
              fromStatus: null,
              toStatus: 'INITIATED',
              amountInPaise: created.amountInPaise,
              source: 'API',
            },
          });

          return created;
        });

        // Call gateway simulator with strict timeout; a timeout leaves payment PENDING and never re-charges
        let gatewayRef: string | null = null;
        try {
          const gwRes = await fetch(`${config.gatewayUrl}/api/gateway/orders`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-correlation-id': getCorrelationId() ?? randomUUID(),
            },
            body: JSON.stringify({
              paymentId: payment.id,
              amountInPaise: payment.amountInPaise,
              callbackUrl: `${process.env['SELF_BASE_URL'] ?? 'http://localhost:3002'}/api/v1/payments/callback`,
            }),
            signal: AbortSignal.timeout(3000),
          });
          if (gwRes.ok) {
            const gwJson = (await gwRes.json()) as { gatewayRef?: string };
            gatewayRef = gwJson.gatewayRef ?? null;
          }
        } catch {
          // Timeout or transient network failure: transition to PENDING for later callback or reconciliation
        }

        const updated = await prisma.$transaction(async (tx) => {
          const next = await tx.payment.update({
            where: { id: payment.id },
            data: {
              status: 'PENDING',
              ...(gatewayRef ? { gatewayRef } : {}),
            },
          });

          await tx.financialLedgerEntry.create({
            data: {
              paymentId: next.id,
              eventType: 'PAYMENT_PENDING',
              fromStatus: 'INITIATED',
              toStatus: 'PENDING',
              amountInPaise: next.amountInPaise,
              source: 'API',
              metadata: gatewayRef ? { gatewayRef } : { gatewayTimeout: true },
            },
          });

          return next;
        });

        sendSuccess(res, updated, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/payments/callback', async (req, res, next) => {
    try {
      const input = CallbackSchema.parse(req.body);
      const correlationId = getCorrelationId() ?? randomUUID();
      const now = new Date();

      const result = await prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT id FROM payments WHERE id = ${input.paymentId}::uuid FOR UPDATE`,
        );
        if (rows.length === 0) {
          throw new NotFoundError('Payment', input.paymentId);
        }

        const current = await tx.payment.findUniqueOrThrow({ where: { id: input.paymentId } });
        const transition = evaluateCallbackTransition(
          current.status as PaymentStatus,
          input.status,
        );

        await tx.financialLedgerEntry.create({
          data: {
            paymentId: current.id,
            eventType: transition.changed ? `CALLBACK_${transition.nextStatus}` : 'CALLBACK_IGNORED',
            fromStatus: current.status,
            toStatus: transition.nextStatus,
            amountInPaise: current.amountInPaise,
            source: 'GATEWAY_CALLBACK',
            metadata: {
              gatewayRef: input.gatewayRef,
              callbackOutcome: input.status,
              reason: transition.reason,
            },
          },
        });

        if (!transition.changed) {
          return { payment: current, transition };
        }

        const updated = await tx.payment.update({
          where: { id: current.id },
          data: {
            status: transition.nextStatus,
            gatewayRef: current.gatewayRef ?? input.gatewayRef,
            callbackStatus: input.status,
            ...(transition.nextStatus === 'SUCCESS' && !current.settledAt ? { settledAt: now } : {}),
          },
        });

        if (transition.shouldEmitSuccessEvent) {
          await tx.outboxEvent.create({
            data: {
              eventId: randomUUID(),
              eventType: 'payment.succeeded',
              eventVersion: 1,
              routingKey: 'payment.succeeded',
              aggregateId: updated.id,
              correlationId,
              payload: {
                paymentId: updated.id,
                applicationId: updated.applicationId,
                candidateId: updated.candidateId,
                purpose: updated.purpose,
                amountInPaise: updated.amountInPaise,
                gatewayRef: updated.gatewayRef ?? input.gatewayRef,
                settledAt: (updated.settledAt ?? now).toISOString(),
              },
              occurredAt: now,
            },
          });
        }

        return { payment: updated, transition };
      });

      sendSuccess(res, {
        payment: result.payment,
        transition: result.transition,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/payments/:id/reconcile',
    authenticate,
    requireRole('FINANCE', 'BOARD_ADMIN', 'IT_OPERATOR'),
    async (req, res, next) => {
      try {
        const paymentId = String(req.params['id']);
        const correlationId = getCorrelationId() ?? randomUUID();
        const now = new Date();

        const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
        if (!payment) {
          throw new NotFoundError('Payment', paymentId);
        }

        const refOrId = payment.gatewayRef ?? payment.id;
        const gwRes = await fetch(`${config.gatewayUrl}/api/gateway/orders/${refOrId}/status`, {
          headers: { 'x-correlation-id': correlationId },
          signal: AbortSignal.timeout(3000),
        });

        if (!gwRes.ok) {
          throw new NotFoundError('GatewayOrder', refOrId);
        }
        const gwBody = (await gwRes.json()) as { status: GatewayOutcome; gatewayRef: string };

        const result = await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
          const current = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
          const transition = evaluateReconciliationTransition(
            current.status as PaymentStatus,
            gwBody.status,
          );

          await tx.financialLedgerEntry.create({
            data: {
              paymentId: current.id,
              eventType: transition.changed ? `RECONCILED_${transition.nextStatus}` : 'RECONCILED_NOOP',
              fromStatus: current.status,
              toStatus: transition.nextStatus,
              amountInPaise: current.amountInPaise,
              source: 'RECONCILIATION',
              metadata: {
                gatewayStatus: gwBody.status,
                reason: transition.reason,
              },
            },
          });

          if (!transition.changed) {
            return { payment: current, transition };
          }

          const updated = await tx.payment.update({
            where: { id: current.id },
            data: {
              status: transition.nextStatus,
              reconciledStatus: gwBody.status,
              gatewayRef: current.gatewayRef ?? gwBody.gatewayRef,
              ...(transition.nextStatus === 'SUCCESS' && !current.settledAt ? { settledAt: now } : {}),
            },
          });

          if (transition.shouldEmitSuccessEvent) {
            await tx.outboxEvent.create({
              data: {
                eventId: randomUUID(),
                eventType: 'payment.succeeded',
                eventVersion: 1,
                routingKey: 'payment.succeeded',
                aggregateId: updated.id,
                correlationId,
                payload: {
                  paymentId: updated.id,
                  applicationId: updated.applicationId,
                  candidateId: updated.candidateId,
                  purpose: updated.purpose,
                  amountInPaise: updated.amountInPaise,
                  gatewayRef: updated.gatewayRef ?? gwBody.gatewayRef,
                  settledAt: (updated.settledAt ?? now).toISOString(),
                },
                occurredAt: now,
              },
            });
          }

          return { payment: updated, transition };
        });

        sendSuccess(res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/refunds/objection',
    authenticate,
    requireRole('FINANCE', 'CONTROLLER_OF_EXAMS', 'BOARD_ADMIN'),
    async (req, res, next) => {
      try {
        const input = ObjectionRefundSchema.parse(req.body);
        const correlationId = getCorrelationId() ?? randomUUID();
        const now = new Date();

        const existingRefund = await prisma.refund.findUnique({
          where: { objectionId: input.objectionId },
        });
        if (existingRefund) {
          sendSuccess(res, existingRefund, 200);
          return;
        }

        const refund = await prisma.$transaction(async (tx) => {
          const created = await tx.refund.create({
            data: {
              paymentId: input.paymentId,
              objectionId: input.objectionId,
              candidateId: input.candidateId,
              amountInPaise: input.amountInPaise,
              status: 'REFUNDED',
              gatewayRefundRef: `rfnd-${randomUUID().slice(0, 12)}`,
            },
          });

          await tx.payment.update({
            where: { id: input.paymentId },
            data: { status: 'REFUNDED' },
          });

          await tx.financialLedgerEntry.create({
            data: {
              paymentId: input.paymentId,
              eventType: 'OBJECTION_REFUND_COMPLETED',
              fromStatus: 'SUCCESS',
              toStatus: 'REFUNDED',
              amountInPaise: input.amountInPaise,
              source: 'REFUND_WORKER',
              metadata: { objectionId: input.objectionId, refundId: created.id },
            },
          });

          await tx.outboxEvent.create({
            data: {
              eventId: randomUUID(),
              eventType: 'payment.refund_completed',
              eventVersion: 1,
              routingKey: 'payment.refund_completed',
              aggregateId: created.id,
              correlationId,
              payload: {
                refundId: created.id,
                objectionId: input.objectionId,
                candidateId: input.candidateId,
                amountInPaise: input.amountInPaise,
                refundedAt: now.toISOString(),
              },
              occurredAt: now,
            },
          });

          return created;
        });

        sendSuccess(res, refund, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/payments', authenticate, async (req: AuthenticatedRequest, res, next) => {
    try {
      const principal = req.principal!;
      const where =
        principal.role === 'CANDIDATE'
          ? { candidateId: principal.candidateId ?? '__none__' }
          : {};

      const items = await prisma.payment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 100,
      });

      sendSuccess(res, { items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/payments/:id/ledger', authenticate, async (req: AuthenticatedRequest, res, next) => {
    try {
      const id = String(req.params['id']);
      const payment = await prisma.payment.findUnique({ where: { id } });
      if (!payment) {
        throw new NotFoundError('Payment', id);
      }
      if (req.principal?.role === 'CANDIDATE' && payment.candidateId !== req.principal.candidateId) {
        throw new AuthorizationError('Cannot view another candidate ledger');
      }

      const entries = await prisma.financialLedgerEntry.findMany({
        where: { paymentId: id },
        orderBy: { createdAt: 'asc' },
      });

      sendSuccess(res, { payment, entries });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
