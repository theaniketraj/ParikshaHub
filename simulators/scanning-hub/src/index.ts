import { createHash } from 'node:crypto';
import express from 'express';
import { correlationIdMiddleware, createHealthRouter } from '@parikshahub/configuration';
import { createLogger } from '@parikshahub/logging';
import { z } from 'zod';

const logger = createLogger('scanning-hub-simulator');

const UploadBatchRequestSchema = z.object({
  assessmentServiceUrl: z.string().url().default('http://localhost:3004'),
  authToken: z.string().min(1),
  batchKey: z.string().min(4),
  hubCode: z.string().default('HUB-01'),
  examCycleId: z.string().uuid(),
  shiftId: z.string().uuid(),
  sheets: z.array(
    z.object({
      sheetKey: z.string().min(1),
      candidateId: z.string().uuid(),
      responses: z.array(z.string()).optional(),
      corrupt: z.boolean().default(false),
    }),
  ),
  interruptAfter: z.number().int().min(0).optional(),
});

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(correlationIdMiddleware);
app.use(createHealthRouter('scanning-hub-simulator'));

app.post('/api/hub/upload-batch', async (req, res) => {
  const input = UploadBatchRequestSchema.parse(req.body);

  const initRes = await fetch(`${input.assessmentServiceUrl}/api/v1/scan-batches/init`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${input.authToken}`,
    },
    body: JSON.stringify({
      batchKey: input.batchKey,
      hubCode: input.hubCode,
      examCycleId: input.examCycleId,
      shiftId: input.shiftId,
      totalSheets: input.sheets.length,
    }),
  });

  const initJson = (await initRes.json()) as {
    data: { batch: { id: string }; resumed: boolean; uploadedSheetKeys: string[] };
  };
  const batchId = initJson.data.batch.id;
  const alreadyUploaded = new Set(initJson.data.uploadedSheetKeys);

  let uploadedNow = 0;
  let isolatedCorrupt = 0;
  let interrupted = false;

  for (const sheet of input.sheets) {
    if (alreadyUploaded.has(sheet.sheetKey)) {
      continue;
    }

    if (input.interruptAfter !== undefined && uploadedNow >= input.interruptAfter) {
      interrupted = true;
      break;
    }

    const rawBytes = sheet.corrupt
      ? Buffer.from(`CORRUPT-BYTES-${sheet.sheetKey}`, 'utf8')
      : Buffer.from(`OMR-SHEET:${sheet.candidateId}:${sheet.sheetKey}:VALID`, 'utf8');
    const sha256Checksum = createHash('sha256').update(rawBytes).digest('hex');

    const upRes = await fetch(`${input.assessmentServiceUrl}/api/v1/scan-batches/${batchId}/upload-sheet`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${input.authToken}`,
      },
      body: JSON.stringify({
        sheetKey: sheet.sheetKey,
        candidateId: sheet.candidateId,
        shiftId: input.shiftId,
        imageBase64: rawBytes.toString('base64'),
        sha256Checksum,
        ...(sheet.responses ? { responses: sheet.responses } : {}),
      }),
    });

    const upJson = (await upRes.json()) as { data: { isolated?: boolean } };
    if (upJson.data.isolated) isolatedCorrupt += 1;
    uploadedNow += 1;
  }

  if (!interrupted) {
    await fetch(`${input.assessmentServiceUrl}/api/v1/scan-batches/${batchId}/complete`, {
      method: 'POST',
      headers: { authorization: `Bearer ${input.authToken}` },
    });
  }

  res.json({
    batchId,
    resumed: initJson.data.resumed,
    skippedAlreadyUploaded: alreadyUploaded.size,
    uploadedNow,
    isolatedCorrupt,
    interrupted,
  });
});

const port = Number(process.env['PORT'] ?? 4004);
app.listen(port, () => {
  logger.info({ port }, 'scanning-hub-simulator listening');
});
