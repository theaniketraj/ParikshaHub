import { randomUUID } from 'node:crypto';
import express from 'express';
import { correlationIdMiddleware, createHealthRouter } from '@parikshahub/configuration';
import { createLogger } from '@parikshahub/logging';
import { z } from 'zod';

const logger = createLogger('sms-vendor-simulator');

const faultConfig = {
  rateLimitPerSec: 100,
  silentLossRate: 0.02,
  responseDelayMs: 10,
  forceFailAll: false,
};

let windowStartMs = Date.now();
let windowCount = 0;

const messages = new Map<string, { messageId: string; to: string; body: string; status: 'ACCEPTED' | 'DELIVERED' | 'DROPPED_SILENTLY' }>();

const app = express();
app.use(express.json());
app.use(correlationIdMiddleware);
app.use(createHealthRouter('sms-vendor-simulator'));

app.post('/api/sms/faults', (req, res) => {
  const parsed = z
    .object({
      rateLimitPerSec: z.number().int().positive().optional(),
      silentLossRate: z.number().min(0).max(1).optional(),
      responseDelayMs: z.number().int().min(0).max(10_000).optional(),
      forceFailAll: z.boolean().optional(),
    })
    .parse(req.body);
  Object.assign(faultConfig, parsed);
  res.json(faultConfig);
});

app.post('/api/sms/send', async (req, res) => {
  const input = z
    .object({
      to: z.string().min(5),
      body: z.string().min(1),
      businessId: z.string().min(1),
    })
    .parse(req.body);

  const now = Date.now();
  if (now - windowStartMs >= 1000) {
    windowStartMs = now;
    windowCount = 0;
  }
  windowCount += 1;
  if (windowCount > faultConfig.rateLimitPerSec) {
    res.status(429).json({ error: 'SMS rate limit exceeded (100 msg/s)' });
    return;
  }

  if (faultConfig.responseDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, faultConfig.responseDelayMs));
  }

  if (faultConfig.forceFailAll) {
    res.status(503).json({ error: 'Simulated SMS provider outage' });
    return;
  }

  const messageId = `sms_${randomUUID().slice(0, 12)}`;
  const dropped = Math.random() < faultConfig.silentLossRate;

  messages.set(messageId, {
    messageId,
    to: input.to,
    body: input.body,
    status: dropped ? 'DROPPED_SILENTLY' : 'DELIVERED',
  });

  // Even when silently dropped, vendor returns 202 ACCEPTED (realistic silent loss!)
  res.status(202).json({ messageId, status: 'ACCEPTED' });
});

app.get('/api/sms/status/:messageId', (req, res) => {
  const item = messages.get(String(req.params['messageId']));
  if (!item) {
    res.status(404).json({ error: 'Unknown messageId' });
    return;
  }
  res.json({
    messageId: item.messageId,
    status: item.status === 'DROPPED_SILENTLY' ? 'UNKNOWN' : 'DELIVERED',
  });
});

const port = Number(process.env['PORT'] ?? 4002);
app.listen(port, () => logger.info({ port }, 'sms-vendor-simulator listening'));
