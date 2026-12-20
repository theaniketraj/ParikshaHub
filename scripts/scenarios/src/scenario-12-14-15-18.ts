import { randomUUID } from 'node:crypto';
import { parseEventEnvelope } from '@parikshahub/event-contracts';
import { createSeededRng } from '@parikshahub/testing';

const APP_URL = process.env['APPLICATION_SERVICE_URL'] ?? 'http://localhost:3001';
const RESULTS_URL = process.env['RESULTS_SERVICE_URL'] ?? 'http://localhost:3005';
const INTEG_URL = process.env['INTEGRATION_SERVICE_URL'] ?? 'http://localhost:3006';
const DEPT_WEBHOOK_URL = process.env['DEPARTMENT_WEBHOOK_URL'] ?? 'http://department-endpoint:4005/api/department/webhook';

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

export async function runScenario12(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc12-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 12] Starting with seed=${seed}, correlationId=${correlationId}`);

  const ctrlToken = await loginAs('controller@parikshahub.local');
  const s1 = randomUUID();
  const s2 = randomUUID();
  const c1 = randomUUID();
  const c2 = randomUUID();

  // Shift 1 has zero variance (both 60.00) -> normalised must equal overall mean (60.00)
  // c2 has fewer wrong answers -> ranks #1 ahead of c1
  const prep = await apiJson<{ data: { revision: { id: string }; overallMean: string } }>(
    `${RESULTS_URL}/api/v1/results/revisions/prepare`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${ctrlToken}` },
      body: JSON.stringify({
        examCycleId: randomUUID(),
        reason: 'Scenario 12 Normalisation Edge Cases',
        scores: [
          { candidateId: c1, shiftId: s1, rawMarks: '60.00', wrongCount: 4, dateOfBirth: '1999-01-01' },
          { candidateId: c2, shiftId: s1, rawMarks: '60.00', wrongCount: 1, dateOfBirth: '1999-01-01' },
          { candidateId: randomUUID(), shiftId: s2, rawMarks: '80.00', wrongCount: 0, dateOfBirth: '1999-01-01' },
          { candidateId: randomUUID(), shiftId: s2, rawMarks: '40.00', wrongCount: 6, dateOfBirth: '1999-01-01' },
        ],
      }),
    },
  );

  await apiJson(`${RESULTS_URL}/api/v1/results/revisions/${prep.body.data.revision.id}/publish-now`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ctrlToken}` },
  });

  const r1 = await apiJson<{ data: { result: { normalisedMarks: string; meritRank: number } } }>(
    `${RESULTS_URL}/api/v1/results/lookup/${c1}`,
  );
  const r2 = await apiJson<{ data: { result: { normalisedMarks: string; meritRank: number } } }>(
    `${RESULTS_URL}/api/v1/results/lookup/${c2}`,
  );

  if (r1.body.data.result.normalisedMarks !== '60.00' || r2.body.data.result.normalisedMarks !== '60.00') {
    throw new Error(`Expected 60.00 for shift_sd==0, got ${r1.body.data.result.normalisedMarks}`);
  }
  if (r2.body.data.result.meritRank >= r1.body.data.result.meritRank) {
    throw new Error('Expected candidate with fewer wrong answers to rank higher');
  }

  console.log(`[Scenario 12] PASS (correlationId=${correlationId}, zeroSdNormalised=60.00)`);
}

export async function runScenario14(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc14-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 14] Starting with seed=${seed}, correlationId=${correlationId}`);

  const ctrlToken = await loginAs('controller@parikshahub.local');
  const candId = randomUUID();

  const prep = await apiJson<{ data: { revision: { id: string } } }>(
    `${RESULTS_URL}/api/v1/results/revisions/prepare`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${ctrlToken}` },
      body: JSON.stringify({
        examCycleId: randomUUID(),
        reason: 'Scenario 14 Read Model Independence',
        scores: [
          { candidateId: candId, shiftId: randomUUID(), rawMarks: '91.25', wrongCount: 1, dateOfBirth: '1998-08-08' },
        ],
      }),
    },
  );

  await apiJson(`${RESULTS_URL}/api/v1/results/revisions/${prep.body.data.revision.id}/publish-now`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ctrlToken}` },
  });

  // Lookup served directly from Redis read model without touching scoring services
  const lookup = await apiJson<{ data: { source: string; result: { rawMarks: string } } }>(
    `${RESULTS_URL}/api/v1/results/lookup/${candId}`,
  );
  if (lookup.status !== 200 || lookup.body.data.source !== 'redis' || lookup.body.data.result.rawMarks !== '91.25') {
    throw new Error(`Expected Redis-served result, got ${JSON.stringify(lookup)}`);
  }

  console.log(`[Scenario 14] PASS (correlationId=${correlationId}, source=redis)`);
}

export async function runScenario15(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc15-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 15] Starting with seed=${seed}, correlationId=${correlationId}`);

  const ctrlToken = await loginAs('controller@parikshahub.local');
  const itToken = await loginAs('itops@parikshahub.local');
  const examCycleId = randomUUID();
  const shiftId = randomUUID();
  const candId = randomUUID();

  // Revision 1
  const prep1 = await apiJson<{ data: { revision: { id: string; revisionNumber: number } } }>(
    `${RESULTS_URL}/api/v1/results/revisions/prepare`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${ctrlToken}` },
      body: JSON.stringify({
        examCycleId,
        reason: 'Initial Publication v1',
        scores: [{ candidateId: candId, shiftId, rawMarks: '70.00', wrongCount: 4, dateOfBirth: '1999-04-04' }],
      }),
    },
  );
  await apiJson(`${RESULTS_URL}/api/v1/results/revisions/${prep1.body.data.revision.id}/publish-now`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ctrlToken}` },
  });

  // Revision 2 correction -> preserves previousMarks ('70.00')
  const prep2 = await apiJson<{ data: { revision: { id: string; revisionNumber: number } } }>(
    `${RESULTS_URL}/api/v1/results/revisions/prepare`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${ctrlToken}` },
      body: JSON.stringify({
        examCycleId,
        reason: 'Answer key revision correction v2',
        scores: [{ candidateId: candId, shiftId, rawMarks: '75.00', wrongCount: 3, dateOfBirth: '1999-04-04' }],
      }),
    },
  );
  await apiJson(`${RESULTS_URL}/api/v1/results/revisions/${prep2.body.data.revision.id}/publish-now`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ctrlToken}` },
  });

  const lookup = await apiJson<{
    data: { result: { revisionNumber: number; rawMarks: string; previousMarks: string | null } };
  }>(`${RESULTS_URL}/api/v1/results/lookup/${candId}`);

  if (
    lookup.body.data.result.revisionNumber !== 2 ||
    lookup.body.data.result.rawMarks !== '75.00' ||
    lookup.body.data.result.previousMarks !== '70.00'
  ) {
    throw new Error(`Revision v2 provenance check failed: ${JSON.stringify(lookup.body.data.result)}`);
  }

  // Notify department of revision correction
  const deptCode = `DEPT15-${Date.now().toString(36)}`;
  await apiJson(`${INTEG_URL}/api/v1/departments/register`, {
    method: 'POST',
    headers: { authorization: `Bearer ${itToken}` },
    body: JSON.stringify({
      code: deptCode,
      name: 'Education Department',
      webhookUrl: DEPT_WEBHOOK_URL,
      hmacSecret: 'parikshahub-department-hmac-secret',
    }),
  });
  const notifyRes = await apiJson<{ data: { status: string } }>(`${INTEG_URL}/api/v1/departments/notify`, {
    method: 'POST',
    headers: { authorization: `Bearer ${itToken}` },
    body: JSON.stringify({
      departmentCode: deptCode,
      eventType: 'results.revision_corrected',
      payload: { examCycleId, revisionNumber: 2 },
    }),
  });
  if (notifyRes.body.data.status !== 'ACKNOWLEDGED') {
    throw new Error(`Expected department ACKNOWLEDGED, got ${notifyRes.body.data.status}`);
  }

  console.log(`[Scenario 15] PASS (correlationId=${correlationId}, revision=v2, previousMarks=70.00)`);
}

export async function runScenario18(seed: number): Promise<void> {
  const correlationId = `sc18-${seed}`;
  console.log(`[Scenario 18] Starting schema evolution & version coexistence check`);

  const v1 = parseEventEnvelope({
    eventId: randomUUID(),
    eventType: 'payment.succeeded',
    eventVersion: 1,
    occurredAt: new Date().toISOString(),
    correlationId,
    aggregateId: randomUUID(),
    payload: {
      paymentId: randomUUID(),
      applicationId: randomUUID(),
      candidateId: randomUUID(),
      purpose: 'EXAM_FEE',
      amountInPaise: 50_000,
      gatewayRef: 'gw-v1',
      settledAt: new Date().toISOString(),
    },
  });

  // Forward-compatible v2 payload with additive fields coexists alongside v1
  const v2 = parseEventEnvelope({
    eventId: randomUUID(),
    eventType: 'payment.succeeded',
    eventVersion: 2,
    occurredAt: new Date().toISOString(),
    correlationId,
    aggregateId: randomUUID(),
    payload: {
      paymentId: randomUUID(),
      applicationId: randomUUID(),
      candidateId: randomUUID(),
      purpose: 'EXAM_FEE',
      amountInPaise: 50_000,
      gatewayRef: 'gw-v2',
      settledAt: new Date().toISOString(),
      settlementChannel: 'UPI_INTENT',
    },
  });

  if (v1.eventVersion !== 1 || v2.eventVersion !== 2) {
    throw new Error('Event version coexistence failed');
  }

  console.log(`[Scenario 18] PASS (correlationId=${correlationId}, v1+v2 coexistent)`);
}
