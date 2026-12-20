import { randomUUID } from 'node:crypto';
import { createSeededRng } from '@parikshahub/testing';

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

export async function runScenario2(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc2-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 2] Starting with seed=${seed}, correlationId=${correlationId}`);

  // 1. Login as Controller of Exams
  const loginRes = await apiJson<{ success: boolean; data: { token: string } }>(
    `${APP_URL}/api/v1/auth/login`,
    {
      method: 'POST',
      headers: { 'x-correlation-id': correlationId },
      body: JSON.stringify({
        email: 'controller@parikshahub.local',
        password: 'DemoPassword!2026',
      }),
    },
  );
  if (loginRes.status !== 200) {
    throw new Error(`Controller login failed: ${JSON.stringify(loginRes)}`);
  }
  const token = loginRes.body.data.token;

  // 2. Create 3 districts and 3 centres with distinct accessibility capabilities
  const tag = `${seed}${randomUUID().slice(0, 6)}`;
  const dCodes = [`2D1-${tag}`, `2D2-${tag}`, `2D3-${tag}`];
  for (const code of dCodes) {
    await apiJson(`${EXAM_OPS_URL}/api/v1/districts`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'x-correlation-id': correlationId },
      body: JSON.stringify({ code, name: `District ${code}` }),
    });
  }

  await apiJson(`${EXAM_OPS_URL}/api/v1/centres`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'x-correlation-id': correlationId },
    body: JSON.stringify({
      code: `2C1-${tag}`,
      name: 'Standard Upper Floor Centre',
      districtCode: dCodes[0],
      hasGroundFloor: false,
      supportsScribe: false,
      shifts: [{ shiftCode: 'S1', examDate: '2026-12-20', totalCapacity: 30 }],
    }),
  });

  await apiJson(`${EXAM_OPS_URL}/api/v1/centres`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'x-correlation-id': correlationId },
    body: JSON.stringify({
      code: `2C2-${tag}`,
      name: 'Accessible Ground & Scribe Centre',
      districtCode: dCodes[0],
      hasGroundFloor: true,
      supportsScribe: true,
      shifts: [{ shiftCode: 'S1', examDate: '2026-12-20', totalCapacity: 30 }],
    }),
  });

  // 3. Generate 40 deterministic synthetic candidates (including ground-floor & scribe requirements)
  const candidates = Array.from({ length: 40 }, (_, i) => ({
    candidateId: randomUUID(),
    applicationId: randomUUID(),
    appliedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    districtPreferences: [dCodes[0]!, dCodes[1]!, dCodes[2]!] as [string, string, string],
    requiresGroundFloor: i % 5 === 0,
    requiresScribe: i % 10 === 0,
  }));

  const allocRes = await apiJson<{
    success: boolean;
    data: { runId: string; allocatedCount: number; unallocatedCount: number };
  }>(`${EXAM_OPS_URL}/api/v1/allocations/run`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'x-correlation-id': correlationId },
    body: JSON.stringify({ examCycleId: randomUUID(), candidates }),
  });

  if (allocRes.status !== 201 || allocRes.body.data.allocatedCount !== 40) {
    throw new Error(`Expected 40 allocated candidates, got: ${JSON.stringify(allocRes)}`);
  }

  console.log(
    `[Scenario 2] PASS (correlationId=${correlationId}, runId=${allocRes.body.data.runId}, allocated=${allocRes.body.data.allocatedCount})`,
  );
}
