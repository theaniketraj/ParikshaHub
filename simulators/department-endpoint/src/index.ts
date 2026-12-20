import { createHmac } from 'node:crypto';
import express from 'express';
import { correlationIdMiddleware, createHealthRouter } from '@parikshahub/configuration';
import { createLogger } from '@parikshahub/logging';
import { z } from 'zod';

const logger = createLogger('department-endpoint-simulator');
const SIGNING_SECRET = process.env['DEPARTMENT_HMAC_SECRET'] ?? 'parikshahub-department-hmac-secret';

let offline = false;
const receivedByMessageId = new Map<string, { messageId: string; sequenceNumber: number; eventType: string; payload: unknown }>();

const app = express();
app.use(express.json());
app.use(correlationIdMiddleware);
app.use(createHealthRouter('department-endpoint-simulator'));

app.post('/api/department/mode', (req, res) => {
  const body = z.object({ offline: z.boolean() }).parse(req.body);
  offline = body.offline;
  logger.info({ offline }, 'Updated department endpoint availability mode');
  res.json({ offline });
});

app.post('/api/department/webhook', (req, res) => {
  if (offline) {
    res.status(503).json({ error: 'Department endpoint is offline for maintenance' });
    return;
  }

  const signature = req.headers['x-parikshahub-signature'];
  if (typeof signature !== 'string') {
    res.status(401).json({ error: 'Missing HMAC signature' });
    return;
  }

  const rawCanonical = JSON.stringify(req.body);
  const expectedSig = createHmac('sha256', SIGNING_SECRET).update(rawCanonical).digest('hex');
  if (signature !== expectedSig) {
    res.status(403).json({ error: 'Invalid HMAC signature' });
    return;
  }

  const parsed = z
    .object({
      messageId: z.string().uuid(),
      sequenceNumber: z.number().int().positive(),
      eventType: z.string().min(1),
      payload: z.record(z.unknown()),
    })
    .parse(req.body);

  if (receivedByMessageId.has(parsed.messageId)) {
    res.status(200).json({ acknowledged: true, duplicate: true, messageId: parsed.messageId });
    return;
  }

  receivedByMessageId.set(parsed.messageId, parsed);
  res.status(200).json({ acknowledged: true, duplicate: false, messageId: parsed.messageId });
});

app.get('/api/department/received', (_req, res) => {
  const items = Array.from(receivedByMessageId.values()).sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  res.json({ count: items.length, items });
});

const port = Number(process.env['PORT'] ?? 4005);
app.listen(port, () => logger.info({ port }, 'department-endpoint-simulator listening'));
