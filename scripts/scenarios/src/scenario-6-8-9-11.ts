import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSeededRng, waitForCondition } from '@parikshahub/testing';

const APP_URL = process.env['APPLICATION_SERVICE_URL'] ?? 'http://localhost:3001';
const ASSESS_URL = process.env['ASSESSMENT_SERVICE_URL'] ?? 'http://localhost:3004';
const HUB_ASSESS_URL = process.env['SCANNING_HUB_ASSESSMENT_URL'] ?? 'http://assessment-service:3004';
const RESULTS_URL = process.env['RESULTS_SERVICE_URL'] ?? 'http://localhost:3005';
const HUB_URL = process.env['SCANNING_HUB_URL'] ?? 'http://localhost:4004';
const SCORING_WORKER_ENTRY = fileURLToPath(
  new URL('../../../workers/scoring-worker/dist/index.js', import.meta.url),
);

async function apiJson<T>(url: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(url, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

async function loginAs(email: string): Promise<string> {
  const res = await apiJson<{ data: { token: string } }>(`${APP_URL}/api/v1/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email, password: 'DemoPassword!2026' }),
  });
  return res.body.data.token;
}

export async function runScenario6(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc6-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 6] Starting with seed=${seed}, correlationId=${correlationId}`);

  const hubToken = await loginAs('scanhub@parikshahub.local');
  const expertToken = await loginAs('expert@parikshahub.local');
  const shiftId = randomUUID();
  const candAbsent = randomUUID();

  // Upload sheet first (before attendance arrives)
  await apiJson(`${HUB_URL}/api/hub/upload-batch`, {
    method: 'POST',
    body: JSON.stringify({
      assessmentServiceUrl: HUB_ASSESS_URL,
      authToken: hubToken,
      batchKey: `batch-sc6-${Date.now().toString(36)}`,
      examCycleId: randomUUID(),
      shiftId,
      sheets: [{ sheetKey: 'S6-1', candidateId: candAbsent, responses: ['A', 'B'], corrupt: false }],
    }),
  });

  // Late ABSENT attendance event arrives -> must flag the uploaded sheet ABSENT_FLAGGED
  const attRes = await apiJson<{ data: { ingested: number; flaggedSheets: number } }>(
    `${ASSESS_URL}/api/v1/attendance/batch`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${hubToken}` },
      body: JSON.stringify({
        records: [
          {
            candidateId: candAbsent,
            shiftId,
            status: 'ABSENT',
            sourceEventId: `att-${correlationId}-${Date.now().toString(36)}`,
            recordedAt: new Date().toISOString(),
          },
        ],
      }),
    },
  );
  if (attRes.body.data.flaggedSheets !== 1) {
    throw new Error(`Expected 1 sheet flagged ABSENT_FLAGGED, got ${JSON.stringify(attRes.body.data)}`);
  }

  // Clean up manual review item so other scenarios' publication gate stays clear
  const mr = await apiJson<{ data: { items: Array<{ id: string }> } }>(`${ASSESS_URL}/api/v1/manual-review`, {
    headers: { authorization: `Bearer ${expertToken}` },
  });
  for (const item of mr.body.data.items) {
    await apiJson(`${ASSESS_URL}/api/v1/manual-review/${item.id}/resolve`, {
      method: 'POST',
      headers: { authorization: `Bearer ${expertToken}` },
      body: JSON.stringify({ resolution: 'RESOLVED_INVALID' }),
    });
  }

  console.log(`[Scenario 6] PASS (correlationId=${correlationId}, flaggedSheets=1)`);
}

export async function runScenario8(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc8-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 8] Starting with seed=${seed}, correlationId=${correlationId}`);

  const hubToken = await loginAs('scanhub@parikshahub.local');
  const expertToken = await loginAs('expert@parikshahub.local');
  const shiftId = randomUUID();
  const examCycleId = randomUUID();

  const initRes = await apiJson<{ data: { batch: { id: string } } }>(`${ASSESS_URL}/api/v1/scan-batches/init`, {
    method: 'POST',
    headers: { authorization: `Bearer ${hubToken}` },
    body: JSON.stringify({
      batchKey: `batch-sc8-${Date.now().toString(36)}`,
      hubCode: 'HUB-08',
      examCycleId,
      shiftId,
      totalSheets: 2,
    }),
  });
  const batchId = initRes.body.data.batch.id;

  // Upload 1 corrupt checksum sheet -> isolated as CORRUPT
  const badBuf = Buffer.from('OMR-SHEET:bad', 'utf8');
  const badUp = await apiJson<{ data: { isolated: boolean } }>(
    `${ASSESS_URL}/api/v1/scan-batches/${batchId}/upload-sheet`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${hubToken}` },
      body: JSON.stringify({
        sheetKey: 'BAD-1',
        candidateId: randomUUID(),
        shiftId,
        imageBase64: badBuf.toString('base64'),
        sha256Checksum: '0'.repeat(64),
      }),
    },
  );
  if (!badUp.body.data.isolated) {
    throw new Error('Expected checksum-mismatch sheet to be isolated as CORRUPT');
  }

  // Upload 1 valid sheet in same batch -> succeeds cleanly
  const goodBuf = Buffer.from('OMR-SHEET:good-candidate', 'utf8');
  const goodSha = createHash('sha256').update(goodBuf).digest('hex');
  const goodUp = await apiJson<{ status: number; data: { isolated: boolean } }>(
    `${ASSESS_URL}/api/v1/scan-batches/${batchId}/upload-sheet`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${hubToken}` },
      body: JSON.stringify({
        sheetKey: 'GOOD-1',
        candidateId: randomUUID(),
        shiftId,
        imageBase64: goodBuf.toString('base64'),
        sha256Checksum: goodSha,
        responses: ['A', 'B'],
      }),
    },
  );
  if (goodUp.status !== 201 || goodUp.body.data.isolated) {
    throw new Error('Expected valid sheet in same batch to ingest cleanly');
  }

  // Clean up corrupt item
  const mr = await apiJson<{ data: { items: Array<{ id: string }> } }>(`${ASSESS_URL}/api/v1/manual-review`, {
    headers: { authorization: `Bearer ${expertToken}` },
  });
  for (const item of mr.body.data.items) {
    await apiJson(`${ASSESS_URL}/api/v1/manual-review/${item.id}/resolve`, {
      method: 'POST',
      headers: { authorization: `Bearer ${expertToken}` },
      body: JSON.stringify({ resolution: 'RESOLVED_INVALID' }),
    });
  }

  console.log(`[Scenario 8] PASS (correlationId=${correlationId}, isolated=true)`);
}

export async function runScenario9(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc9-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 9] Starting with seed=${seed}, correlationId=${correlationId}`);

  const hubToken = await loginAs('scanhub@parikshahub.local');
  const expertToken = await loginAs('expert@parikshahub.local');
  const ctrlToken = await loginAs('controller@parikshahub.local');

  const shiftId = randomUUID();
  const examCycleId = randomUUID();

  // Upload unreadable sheet -> enters MANUAL_REVIEW
  await apiJson(`${HUB_URL}/api/hub/upload-batch`, {
    method: 'POST',
    body: JSON.stringify({
      assessmentServiceUrl: HUB_ASSESS_URL,
      authToken: hubToken,
      batchKey: `batch-sc9-${Date.now().toString(36)}`,
      examCycleId,
      shiftId,
      sheets: [{ sheetKey: 'MR-1', candidateId: randomUUID(), corrupt: false }],
    }),
  });

  const prepRes = await apiJson<{ data: { revision: { id: string } } }>(
    `${RESULTS_URL}/api/v1/results/revisions/prepare`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${ctrlToken}` },
      body: JSON.stringify({
        examCycleId,
        reason: 'Scenario 9 Gate Test',
        scores: [
          { candidateId: randomUUID(), shiftId, rawMarks: '75.00', wrongCount: 1, dateOfBirth: '1999-01-01' },
        ],
      }),
    },
  );
  const revId = prepRes.body.data.revision.id;

  // Attempt to publish while manual review backlog > 0 -> MUST be blocked (422)
  const blockedRes = await apiJson(`${RESULTS_URL}/api/v1/results/revisions/${revId}/publish-now`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ctrlToken}` },
  });
  if (blockedRes.status !== 422) {
    throw new Error(`Expected 422 publication gate block, got ${blockedRes.status}`);
  }

  // Resolve manual review queue -> publication gate clears
  const mr = await apiJson<{ data: { items: Array<{ id: string }> } }>(`${ASSESS_URL}/api/v1/manual-review`, {
    headers: { authorization: `Bearer ${expertToken}` },
  });
  for (const item of mr.body.data.items) {
    await apiJson(`${ASSESS_URL}/api/v1/manual-review/${item.id}/resolve`, {
      method: 'POST',
      headers: { authorization: `Bearer ${expertToken}` },
      body: JSON.stringify({ resolution: 'RESOLVED_INVALID' }),
    });
  }

  const pubRes = await apiJson(`${RESULTS_URL}/api/v1/results/revisions/${revId}/publish-now`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ctrlToken}` },
  });
  if (pubRes.status !== 200) {
    throw new Error(`Expected publication to succeed after clearing manual review, got ${pubRes.status}`);
  }

  console.log(`[Scenario 9] PASS (correlationId=${correlationId}, gateBlockedThenCleared=true)`);
}

export async function runScenario11(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc11-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 11] Starting with seed=${seed}, correlationId=${correlationId}`);

  const hubToken = await loginAs('scanhub@parikshahub.local');
  const expertToken = await loginAs('expert@parikshahub.local');
  const examCycleId = randomUUID();
  const shiftId = randomUUID();

  const sheets = Array.from({ length: 6 }, (_, i) => ({
    sheetKey: `S11-${i}`,
    candidateId: randomUUID(),
    responses: ['A', 'B', 'C'],
    corrupt: false,
  }));

  await apiJson(`${HUB_URL}/api/hub/upload-batch`, {
    method: 'POST',
    body: JSON.stringify({
      assessmentServiceUrl: HUB_ASSESS_URL,
      authToken: hubToken,
      batchKey: `batch-sc11-${Date.now().toString(36)}`,
      examCycleId,
      shiftId,
      sheets,
    }),
  });

  const keyRes = await apiJson<{ data: { answerKey: { id: string } } }>(`${ASSESS_URL}/api/v1/answer-keys`, {
    method: 'POST',
    headers: { authorization: `Bearer ${expertToken}` },
    body: JSON.stringify({
      examCycleId,
      shiftId,
      status: 'PROVISIONAL',
      questions: [
        { questionNumber: 1, correctOptions: ['A'], isDropped: false },
        { questionNumber: 2, correctOptions: ['B'], isDropped: false },
        { questionNumber: 3, correctOptions: ['C'], isDropped: false },
      ],
    }),
  });

  const runRes = await apiJson<{ data: { id: string } }>(`${ASSESS_URL}/api/v1/scoring-runs`, {
    method: 'POST',
    headers: { authorization: `Bearer ${expertToken}` },
    body: JSON.stringify({ examCycleId, shiftId, answerKeyVersionId: keyRes.body.data.answerKey.id }),
  });
  const runId = runRes.body.data.id;

  const workerEnv = {
    ...process.env,
    DATABASE_URL:
      process.env['ASSESSMENT_DATABASE_URL'] ??
      'postgresql://parikshahub:parikshahub@localhost:5432/assessment_db',
  };

  const w1 = spawn('node', [SCORING_WORKER_ENTRY], {
    env: { ...workerEnv, ARTIFICIAL_DELAY_MS: '250' },
    stdio: 'ignore',
  });
  await new Promise((resolve) => setTimeout(resolve, 750));
  w1.kill('SIGKILL');
  console.log('[Scenario 11] Killed scoring-worker #1 mid-run');

  const w2 = spawn('node', [SCORING_WORKER_ENTRY], {
    env: { ...workerEnv, ARTIFICIAL_DELAY_MS: '0' },
    stdio: 'ignore',
  });

  try {
    await waitForCondition(
      async () => {
        const r = await apiJson<{ data: { status: string } }>(`${ASSESS_URL}/api/v1/scoring-runs/${runId}`, {
          headers: { authorization: `Bearer ${expertToken}` },
        });
        return r.body.data.status === 'COMPLETED';
      },
      { timeoutMs: 20_000, label: 'Scoring run completed after worker restart' },
    );

    const scores = await apiJson<{ data: { items: Array<{ candidateId: string }> } }>(
      `${ASSESS_URL}/api/v1/scores/shift/${shiftId}`,
    );
    if (scores.body.data.items.length !== 6) {
      throw new Error(`Expected 6 scored sheets after resume, got ${scores.body.data.items.length}`);
    }
  } finally {
    w2.kill('SIGTERM');
  }

  console.log(`[Scenario 11] PASS (correlationId=${correlationId}, scored=6)`);
}
