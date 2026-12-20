import { randomUUID } from 'node:crypto';
import { createSeededRng } from '@parikshahub/testing';

const APP_URL = process.env['APPLICATION_SERVICE_URL'] ?? 'http://localhost:3001';
const EXAM_OPS_URL = process.env['EXAM_OPS_SERVICE_URL'] ?? 'http://localhost:3003';

async function apiJson<T>(url: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(url, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

export async function runScenario3(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc3-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 3] Starting with seed=${seed}, correlationId=${correlationId}`);

  const loginRes = await apiJson<{ data: { token: string } }>(`${APP_URL}/api/v1/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'controller@parikshahub.local', password: 'DemoPassword!2026' }),
  });
  const token = loginRes.body.data.token;

  const tag = `3${seed}${randomUUID().slice(0, 5)}`;
  const dCodes = [`3D1-${tag}`, `3D2-${tag}`, `3D3-${tag}`];
  for (const code of dCodes) {
    await apiJson(`${EXAM_OPS_URL}/api/v1/districts`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ code, name: `District ${code}` }),
    });
  }

  const c1Res = await apiJson<{ data: { id: string } }>(`${EXAM_OPS_URL}/api/v1/centres`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({
      code: `3C1-${tag}`,
      name: 'Centre To Be Cancelled',
      districtCode: dCodes[0],
      hasGroundFloor: true,
      supportsScribe: true,
      shifts: [{ shiftCode: 'S1', examDate: '2026-12-20', totalCapacity: 3 }],
    }),
  });
  const c1Id = c1Res.body.data.id;

  await apiJson(`${EXAM_OPS_URL}/api/v1/centres`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({
      code: `3C2-${tag}`,
      name: 'Replacement Centre',
      districtCode: dCodes[0],
      hasGroundFloor: true,
      supportsScribe: true,
      shifts: [{ shiftCode: 'S1', examDate: '2026-12-20', totalCapacity: 10 }],
    }),
  });

  const candidates = Array.from({ length: 5 }, (_, i) => ({
    candidateId: randomUUID(),
    applicationId: randomUUID(),
    appliedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    districtPreferences: [dCodes[0]!, dCodes[1]!, dCodes[2]!] as [string, string, string],
    requiresGroundFloor: false,
    requiresScribe: false,
  }));

  await apiJson(`${EXAM_OPS_URL}/api/v1/allocations/run`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ examCycleId: randomUUID(), candidates }),
  });

  // Cancel centre 1 (which holds 3 of the 5 candidates; 2 unaffected in centre 2)
  const cancelRes = await apiJson<{
    data: { audit: { affectedCount: number; reallocatedCount: number } };
  }>(`${EXAM_OPS_URL}/api/v1/centres/${c1Id}/cancel`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ reason: 'Flooding at centre premises' }),
  });

  const audit = cancelRes.body.data.audit;
  if (audit.affectedCount !== 3 || audit.reallocatedCount !== 3) {
    throw new Error(`Expected 3 affected & 3 reallocated, got ${JSON.stringify(audit)}`);
  }

  console.log(`[Scenario 3] PASS (correlationId=${correlationId}, reallocated=${audit.reallocatedCount})`);
}
