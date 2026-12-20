import { randomUUID } from 'node:crypto';
import express from 'express';
import { correlationIdMiddleware, createHealthRouter } from '@parikshahub/configuration';
import { createLogger } from '@parikshahub/logging';
import { z } from 'zod';

const logger = createLogger('payment-gateway-simulator');

interface GatewayFaultConfig {
  duplicateCallbackCount: number;
  callbackDelayMs: number;
  timeoutOnInitiate: boolean;
  contradictStatusQuery: boolean;
  defaultOutcome: 'SUCCESS' | 'FAILED';
}

interface GatewayOrder {
  paymentId: string;
  gatewayRef: string;
  amountInPaise: number;
  callbackUrl: string;
  status: 'PENDING' | 'SUCCESS' | 'FAILED';
}

const faultConfig: GatewayFaultConfig = {
  duplicateCallbackCount: 1,
  callbackDelayMs: 50,
  timeoutOnInitiate: false,
  contradictStatusQuery: false,
  defaultOutcome: 'SUCCESS',
};

const ordersByPaymentId = new Map<string, GatewayOrder>();
const ordersByGatewayRef = new Map<string, GatewayOrder>();

const FaultSchema = z.object({
  duplicateCallbackCount: z.number().int().min(0).max(10).optional(),
  callbackDelayMs: z.number().int().min(0).max(30_000).optional(),
  timeoutOnInitiate: z.boolean().optional(),
  contradictStatusQuery: z.boolean().optional(),
  defaultOutcome: z.enum(['SUCCESS', 'FAILED']).optional(),
});

const CreateOrderSchema = z.object({
  paymentId: z.string().uuid(),
  amountInPaise: z.number().int().positive(),
  callbackUrl: z.string().url(),
});

async function dispatchCallbacks(
  order: GatewayOrder,
  outcome: 'SUCCESS' | 'FAILED',
  count: number,
  delayMs: number,
): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    try {
      await fetch(order.callbackUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          paymentId: order.paymentId,
          gatewayRef: order.gatewayRef,
          status: outcome,
        }),
      });
    } catch (err) {
      logger.warn({ err, paymentId: order.paymentId }, 'Failed to deliver simulated gateway callback');
    }
  }
}

const app = express();
app.use(express.json());
app.use(correlationIdMiddleware);
app.use(createHealthRouter('payment-gateway-simulator'));

app.get('/api/gateway/faults', (_req, res) => {
  res.json(faultConfig);
});

app.post('/api/gateway/faults', (req, res) => {
  const parsed = FaultSchema.parse(req.body);
  Object.assign(faultConfig, parsed);
  logger.info({ faultConfig }, 'Updated gateway fault injection config');
  res.json(faultConfig);
});

app.post('/api/gateway/orders', async (req, res) => {
  const input = CreateOrderSchema.parse(req.body);

  const existing = ordersByPaymentId.get(input.paymentId);
  if (existing) {
    res.status(200).json({ gatewayRef: existing.gatewayRef, status: existing.status });
    return;
  }

  const gatewayRef = `gw_${randomUUID().replaceAll(/-/g, '').slice(0, 14)}`;
  const order: GatewayOrder = {
    paymentId: input.paymentId,
    gatewayRef,
    amountInPaise: input.amountInPaise,
    callbackUrl: input.callbackUrl,
    status: faultConfig.defaultOutcome,
  };
  ordersByPaymentId.set(input.paymentId, order);
  ordersByGatewayRef.set(gatewayRef, order);

  if (faultConfig.duplicateCallbackCount > 0) {
    void dispatchCallbacks(
      order,
      order.status === 'PENDING' ? 'SUCCESS' : order.status,
      faultConfig.duplicateCallbackCount,
      faultConfig.callbackDelayMs,
    );
  }

  if (faultConfig.timeoutOnInitiate) {
    await new Promise((resolve) => setTimeout(resolve, 4500));
  }

  res.status(201).json({ gatewayRef, status: 'PENDING' });
});

app.post('/api/gateway/orders/:paymentId/trigger-callback', async (req, res) => {
  const paymentId = String(req.params['paymentId']);
  const order = ordersByPaymentId.get(paymentId);
  if (!order) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }

  const body = z
    .object({
      status: z.enum(['SUCCESS', 'FAILED']).default('SUCCESS'),
      count: z.number().int().min(1).max(10).default(1),
      delayMs: z.number().int().min(0).max(10_000).default(0),
    })
    .parse(req.body ?? {});

  await dispatchCallbacks(order, body.status, body.count, body.delayMs);
  res.json({ dispatched: body.count, status: body.status });
});

app.get('/api/gateway/orders/:refOrId/status', (req, res) => {
  const key = String(req.params['refOrId']);
  const order = ordersByGatewayRef.get(key) ?? ordersByPaymentId.get(key);
  if (!order) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }

  let reportedStatus = order.status;
  if (faultConfig.contradictStatusQuery) {
    reportedStatus = order.status === 'SUCCESS' ? 'FAILED' : 'SUCCESS';
  }

  res.json({
    paymentId: order.paymentId,
    gatewayRef: order.gatewayRef,
    status: reportedStatus,
  });
});

const port = Number(process.env['PORT'] ?? 4001);
app.listen(port, () => {
  logger.info({ port }, 'payment-gateway-simulator listening');
});
