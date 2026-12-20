import { randomUUID } from 'node:crypto';
import express from 'express';
import { correlationIdMiddleware, createHealthRouter } from '@parikshahub/configuration';
import { createLogger } from '@parikshahub/logging';
import { z } from 'zod';

const logger = createLogger('whatsapp-vendor-simulator');
const deliveries = new Map<string, { messageId: string; to: string; status: 'ACCEPTED' | 'DELIVERED'; deliverAtMs: number }>();

const app = express();
app.use(express.json());
app.use(correlationIdMiddleware);
app.use(createHealthRouter('whatsapp-vendor-simulator'));

app.post('/api/whatsapp/send', (req, res) => {
  const input = z
    .object({
      to: z.string().min(5),
      body: z.string().min(1),
      businessId: z.string().min(1),
    })
    .parse(req.body);

  const messageId = `wa_${randomUUID().slice(0, 12)}`;
  deliveries.set(messageId, {
    messageId,
    to: input.to,
    status: 'ACCEPTED',
    deliverAtMs: Date.now() + 50,
  });

  res.status(202).json({ messageId, status: 'ACCEPTED' });
});

app.get('/api/whatsapp/status/:messageId', (req, res) => {
  const item = deliveries.get(String(req.params['messageId']));
  if (!item) {
    res.status(404).json({ error: 'Unknown messageId' });
    return;
  }
  const status = Date.now() >= item.deliverAtMs ? 'DELIVERED' : 'ACCEPTED';
  res.json({ messageId: item.messageId, status });
});

const port = Number(process.env['PORT'] ?? 4003);
app.listen(port, () => logger.info({ port }, 'whatsapp-vendor-simulator listening'));
