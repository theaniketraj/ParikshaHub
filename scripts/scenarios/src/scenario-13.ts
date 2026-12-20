import { randomUUID } from 'node:crypto';
import { createSeededRng } from '@parikshahub/testing';

const APP_URL = process.env['APPLICATION_SERVICE_URL'] ?? 'http://localhost:3001';
const RESULTS_URL = process.env['RESULTS_SERVICE_URL'] ?? 'http://localhost:3005';

async function apiJson<T>(url: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(url, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

export async function runScenario13(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc13-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 13] Starting with seed=${seed}, correlationId=${correlationId}`);

  const loginRes = await apiJson<{ data: { token: string } }>(`${APP_URL}/api/v1/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'controller@parikshahub.local', password: 'DemoPassword!2026' }),
  });
  const token = loginRes.body.data.token;

  // Set clock to 10:00:00Z
  await apiJson(`${RESULTS_URL}/api/v1/internal/clock`, {
    method: 'POST',
    body: JSON.stringify({ now: '2026-12-25T10:00:00.000Z' }),
  });

  const candId = randomUUID();
  const prepRes = await apiJson<{ data: { revision: { id: string } } }>(
    `${RESULTS_URL}/api/v1/results/revisions/prepare`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({
        examCycleId: randomUUID(),
        reason: 'Scheduled Result Publication v1',
        scores: [
          { candidateId: candId, shiftId: randomUUID(), rawMarks: '88.50', wrongCount: 2, dateOfBirth: '1999-03-11' },
        ],
      }),
    },
  );
  const revisionId = prepRes.body.data.revision.id;

  // Schedule for 12:00:00Z
  await apiJson(`${RESULTS_URL}/api/v1/results/revisions/${revisionId}/schedule`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ scheduledPublishAt: '2026-12-25T12:00:00.000Z' }),
  });

  // Before 12:00:00Z -> lookup must NOT return the result
  const beforeRes = await apiJson(`${RESULTS_URL}/api/v1/results/lookup/${candId}`);
  if (beforeRes.status !== 404) {
    throw new Error(`Expected 404 before scheduled publish time, got ${beforeRes.status}`);
  }

  // Advance clock to 12:00:00Z -> atomic activation must occur
  await apiJson(`${RESULTS_URL}/api/v1/internal/clock`, {
    method: 'POST',
    body: JSON.stringify({ now: '2026-12-25T12:00:00.000Z' }),
  });

  const afterRes = await apiJson<{ data: { source: string; result: { rawMarks: string; meritRank: number } } }>(
    `${RESULTS_URL}/api/v1/results/lookup/${candId}`,
  );
  if (afterRes.status !== 200 || afterRes.body.data.result.rawMarks !== '88.50') {
    throw new Error(`Expected published result after 12:00:00Z, got ${JSON.stringify(afterRes)}`);
  }

  console.log(`[Scenario 13] PASS (correlationId=${correlationId}, source=${afterRes.body.data.source})`);
}
