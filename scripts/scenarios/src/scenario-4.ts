import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createSeededRng, waitForCondition } from '@parikshahub/testing';

const WORKER_ENTRY = fileURLToPath(new URL('../../../workers/admit-card-worker/dist/index.js', import.meta.url));

const APP_URL = process.env['APPLICATION_SERVICE_URL'] ?? 'http://localhost:3001';
const EXAM_OPS_URL = process.env['EXAM_OPS_SERVICE_URL'] ?? 'http://localhost:3003';

async function apiJson<T>(url: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

export async function runScenario4(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc4-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 4] Starting with seed=${seed}, correlationId=${correlationId}`);

  // 1. Login as Controller of Exams
  const loginRes = await apiJson<{ success: boolean; data: { token: string } }>(
    `${APP_URL}/api/v1/auth/login`,
    {
      method: 'POST',
      body: JSON.stringify({
        email: 'controller@parikshahub.local',
        password: 'DemoPassword!2026',
      }),
    },
  );
  const controllerToken = loginRes.body.data.token;

  // 2. Register 6 fresh candidates and allocate them
  const tag = `${seed}${randomUUID().slice(0, 6)}`;
  const dCodes = [`4D1-${tag}`, `4D2-${tag}`, `4D3-${tag}`];
  for (const code of dCodes) {
    const dRes = await apiJson(`${EXAM_OPS_URL}/api/v1/districts`, {
      method: 'POST',
      headers: { authorization: `Bearer ${controllerToken}` },
      body: JSON.stringify({ code, name: `District ${code}` }),
    });
    if (dRes.status !== 201) throw new Error(`District create failed: ${JSON.stringify(dRes)}`);
  }
  const cRes = await apiJson(`${EXAM_OPS_URL}/api/v1/centres`, {
    method: 'POST',
    headers: { authorization: `Bearer ${controllerToken}` },
    body: JSON.stringify({
      code: `4C1-${tag}`,
      name: 'Scenario 4 Centre',
      districtCode: dCodes[0],
      hasGroundFloor: true,
      supportsScribe: true,
      shifts: [{ shiftCode: 'S1', examDate: '2026-12-20', totalCapacity: 20 }],
    }),
  });
  if (cRes.status !== 201) throw new Error(`Centre create failed: ${JSON.stringify(cRes)}`);

  const candidateAccounts: Array<{ candidateId: string; token: string }> = [];
  const allocInputs = [];
  for (let i = 0; i < 6; i += 1) {
    const reg = await apiJson<{ data: { token: string; user: { candidateId: string } } }>(
      `${APP_URL}/api/v1/auth/register`,
      {
        method: 'POST',
        body: JSON.stringify({
          email: `sc4.c${i}.${Date.now().toString(36)}.${tag}@parikshahub.local`,
          password: 'ScenarioPassword!4',
          fullName: `Scenario4 Candidate ${i}`,
          dateOfBirth: '1999-01-01',
        }),
      },
    );
    candidateAccounts.push({
      candidateId: reg.body.data.user.candidateId,
      token: reg.body.data.token,
    });
    allocInputs.push({
      candidateId: reg.body.data.user.candidateId,
      applicationId: randomUUID(),
      appliedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
      districtPreferences: [dCodes[0]!, dCodes[1]!, dCodes[2]!] as [string, string, string],
      requiresGroundFloor: false,
      requiresScribe: false,
    });
  }

  const allocRes = await apiJson<{ data: { allocatedCount: number } }>(`${EXAM_OPS_URL}/api/v1/allocations/run`, {
    method: 'POST',
    headers: { authorization: `Bearer ${controllerToken}`, 'x-correlation-id': correlationId },
    body: JSON.stringify({ examCycleId: randomUUID(), candidates: allocInputs }),
  });
  if (allocRes.status !== 201 || allocRes.body.data.allocatedCount !== 6) {
    throw new Error(`Allocation failed in Scenario 4: ${JSON.stringify(allocRes)}`);
  }

  // 3. Trigger bulk admit card generation for these 6 candidates
  const jobRes = await apiJson<{ data: { id: string; totalCount: number } }>(
    `${EXAM_OPS_URL}/api/v1/admit-cards/generate-bulk`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${controllerToken}`, 'x-correlation-id': correlationId },
      body: JSON.stringify({
        examCycleId: randomUUID(),
        candidateIds: candidateAccounts.map((c) => c.candidateId),
      }),
    },
  );
  if (jobRes.status !== 202 || jobRes.body.data.totalCount !== 6) {
    throw new Error(`Bulk admit card job failed: ${JSON.stringify(jobRes)}`);
  }
  const jobId = jobRes.body.data.id;

  // 4. Spawn worker #1 with artificial delay, then KILL it mid-job!
  const workerEnv = {
    ...process.env,
    DATABASE_URL:
      process.env['EXAM_OPS_DATABASE_URL'] ??
      'postgresql://parikshahub:parikshahub@localhost:5432/exam_ops_db',
  };

  const worker1 = spawn('node', [WORKER_ENTRY], {
    env: { ...workerEnv, ARTIFICIAL_DELAY_MS: '350' },
    stdio: 'inherit',
  });

  await new Promise((resolve) => setTimeout(resolve, 900));
  worker1.kill('SIGKILL');
  console.log('[Scenario 4] Killed admit-card-worker #1 mid-generation');

  // 5. Spawn worker #2 to recover unacknowledged/remaining jobs
  const worker2 = spawn('node', [WORKER_ENTRY], {
    env: { ...workerEnv, ARTIFICIAL_DELAY_MS: '0' },
    stdio: 'inherit',
  });

  try {
    await waitForCondition(
      async () => {
        const res = await apiJson<{ data: { status: string; completedCount: number } }>(
          `${EXAM_OPS_URL}/api/v1/admit-cards/jobs/${jobId}`,
          { headers: { authorization: `Bearer ${controllerToken}` } },
        );
        return res.body.data.status === 'COMPLETED' && res.body.data.completedCount === 6;
      },
      { timeoutMs: 25_000, label: 'Admit card bulk job completed after worker restart' },
    );

    // 6. Verify every candidate has a valid admit card & QR verification succeeds
    for (const cand of candidateAccounts) {
      const cardRes = await apiJson<{ data: { qrToken: string; downloadUrl: string; version: number } }>(
        `${EXAM_OPS_URL}/api/v1/admit-cards/my`,
        { headers: { authorization: `Bearer ${cand.token}` } },
      );
      if (cardRes.status !== 200 || !cardRes.body.data.downloadUrl) {
        throw new Error(`Missing admit card for candidate ${cand.candidateId}`);
      }
      const verifyRes = await apiJson<{ data: { valid: boolean } }>(
        `${EXAM_OPS_URL}/api/v1/admit-cards/verify?token=${encodeURIComponent(cardRes.body.data.qrToken)}`,
      );
      if (!verifyRes.body.data.valid) {
        throw new Error(`QR verification failed for candidate ${cand.candidateId}`);
      }
    }
  } finally {
    worker2.kill('SIGTERM');
  }

  console.log(`[Scenario 4] PASS (correlationId=${correlationId}, jobId=${jobId}, verifiedCards=6)`);
}
