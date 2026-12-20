import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSeededRng, waitForCondition } from '@parikshahub/testing';

const APP_URL = process.env['APPLICATION_SERVICE_URL'] ?? 'http://localhost:3001';
const EXAM_OPS_URL = process.env['EXAM_OPS_SERVICE_URL'] ?? 'http://localhost:3003';
const ADMIT_WORKER_ENTRY = fileURLToPath(
  new URL('../../../workers/admit-card-worker/dist/index.js', import.meta.url),
);

async function apiJson<T>(url: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(url, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

export async function runScenario5(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc5-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 5] Starting with seed=${seed}, correlationId=${correlationId}`);

  const ctrlLogin = await apiJson<{ data: { token: string } }>(`${APP_URL}/api/v1/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'controller@parikshahub.local', password: 'DemoPassword!2026' }),
  });
  const ctrlToken = ctrlLogin.body.data.token;

  const candReg = await apiJson<{ data: { token: string; user: { candidateId: string } } }>(
    `${APP_URL}/api/v1/auth/register`,
    {
      method: 'POST',
      body: JSON.stringify({
        email: `sc5.cand.${Date.now().toString(36)}@parikshahub.local`,
        password: 'ScenarioPassword!5',
        fullName: 'Scenario 5 Candidate',
        dateOfBirth: '1999-02-15',
      }),
    },
  );
  const candToken = candReg.body.data.token;
  const candidateId = candReg.body.data.user.candidateId;

  const tag = `5${seed}${randomUUID().slice(0, 5)}`;
  const dCodes = [`5D1-${tag}`, `5D2-${tag}`, `5D3-${tag}`];
  for (const code of dCodes) {
    await apiJson(`${EXAM_OPS_URL}/api/v1/districts`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ctrlToken}` },
      body: JSON.stringify({ code, name: `District ${code}` }),
    });
  }
  await apiJson(`${EXAM_OPS_URL}/api/v1/centres`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ctrlToken}` },
    body: JSON.stringify({
      code: `5C1-${tag}`,
      name: 'Scenario 5 Centre',
      districtCode: dCodes[0],
      hasGroundFloor: true,
      supportsScribe: true,
      shifts: [{ shiftCode: 'S1', examDate: '2026-12-20', totalCapacity: 10 }],
    }),
  });

  const appRes = await apiJson<{ data: { id: string } }>(`${APP_URL}/api/v1/applications`, {
    method: 'POST',
    headers: { authorization: `Bearer ${candToken}` },
    body: JSON.stringify({ examCycleId: randomUUID(), districtPreferences: dCodes }),
  });

  await apiJson(`${EXAM_OPS_URL}/api/v1/allocations/run`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ctrlToken}` },
    body: JSON.stringify({
      examCycleId: randomUUID(),
      candidates: [
        {
          candidateId,
          applicationId: appRes.body.data.id,
          appliedAt: new Date().toISOString(),
          districtPreferences: dCodes,
          requiresGroundFloor: false,
          requiresScribe: false,
        },
      ],
    }),
  });

  const worker = spawn('node', [ADMIT_WORKER_ENTRY], {
    env: {
      ...process.env,
      DATABASE_URL:
        process.env['EXAM_OPS_DATABASE_URL'] ??
        'postgresql://parikshahub:parikshahub@localhost:5432/exam_ops_db',
    },
    stdio: 'ignore',
  });

  try {
    await apiJson(`${EXAM_OPS_URL}/api/v1/admit-cards/generate-bulk`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ctrlToken}` },
      body: JSON.stringify({ examCycleId: randomUUID(), candidateIds: [candidateId] }),
    });

    await waitForCondition(
      async () => {
        const res = await apiJson<{ status: number; data?: { version: number } }>(
          `${EXAM_OPS_URL}/api/v1/admit-cards/my`,
          { headers: { authorization: `Bearer ${candToken}` } },
        );
        return res.status === 200;
      },
      { timeoutMs: 15_000, label: 'Initial v1 admit card issued' },
    );

    const v1Card = await apiJson<{ data: { qrToken: string; version: number } }>(
      `${EXAM_OPS_URL}/api/v1/admit-cards/my`,
      { headers: { authorization: `Bearer ${candToken}` } },
    );

    // Update photo -> triggers priority-10 reissue via RabbitMQ
    await apiJson(`${APP_URL}/api/v1/candidates/photo`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${candToken}`, 'x-correlation-id': correlationId },
      body: JSON.stringify({
        photoObjectKey: `photos/${candidateId}/updated.jpg`,
        photoChecksum: 'a'.repeat(32),
      }),
    });

    await waitForCondition(
      async () => {
        const res = await apiJson<{ data: { version: number } }>(`${EXAM_OPS_URL}/api/v1/admit-cards/my`, {
          headers: { authorization: `Bearer ${candToken}` },
        });
        return res.body.data.version > v1Card.body.data.version;
      },
      { timeoutMs: 15_000, label: 'Priority v2 admit card reissued' },
    );

    // Old v1 QR token must now return valid: false
    const oldVerify = await apiJson<{ data: { valid: boolean; status: string } }>(
      `${EXAM_OPS_URL}/api/v1/admit-cards/verify?token=${encodeURIComponent(v1Card.body.data.qrToken)}`,
    );
    if (oldVerify.body.data.valid) {
      throw new Error('Old v1 admit card QR token should be invalidated after photo reissue');
    }

    console.log(`[Scenario 5] PASS (correlationId=${correlationId}, oldVersion=${v1Card.body.data.version})`);
  } finally {
    worker.kill('SIGTERM');
  }
}
