import { randomUUID } from 'node:crypto';
import { createSeededRng } from '@parikshahub/testing';

const APP_URL = process.env['APPLICATION_SERVICE_URL'] ?? 'http://localhost:3001';
const ASSESS_URL = process.env['ASSESSMENT_SERVICE_URL'] ?? 'http://localhost:3004';
const HUB_ASSESS_URL = process.env['SCANNING_HUB_ASSESSMENT_URL'] ?? 'http://assessment-service:3004';
const HUB_URL = process.env['SCANNING_HUB_URL'] ?? 'http://localhost:4004';

async function apiJson<T>(url: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(url, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

export async function runScenario7(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc7-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 7] Starting with seed=${seed}, correlationId=${correlationId}`);

  const loginRes = await apiJson<{ data: { token: string } }>(`${APP_URL}/api/v1/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'scanhub@parikshahub.local', password: 'DemoPassword!2026' }),
  });
  const hubToken = loginRes.body.data.token;

  const examCycleId = randomUUID();
  const shiftId = randomUUID();
  const batchKey = `batch-sc7-${seed}-${Date.now().toString(36)}`;

  const sheets = [
    { sheetKey: 'S-01', candidateId: randomUUID(), responses: ['A', 'B', 'C'], corrupt: false },
    { sheetKey: 'S-02', candidateId: randomUUID(), responses: ['B', 'B', 'C'], corrupt: false },
    { sheetKey: 'S-03', candidateId: randomUUID(), corrupt: true },
    { sheetKey: 'S-04', candidateId: randomUUID(), responses: ['A', 'A', 'C'], corrupt: false },
    { sheetKey: 'S-05', candidateId: randomUUID(), responses: ['C', 'B', 'A'], corrupt: false },
  ];

  // 1. Upload interrupted after 2 sheets
  const part1 = await apiJson<{
    batchId: string;
    uploadedNow: number;
    interrupted: boolean;
  }>(`${HUB_URL}/api/hub/upload-batch`, {
    method: 'POST',
    body: JSON.stringify({
      assessmentServiceUrl: HUB_ASSESS_URL,
      authToken: hubToken,
      batchKey,
      examCycleId,
      shiftId,
      sheets,
      interruptAfter: 2,
    }),
  });
  if (!part1.body.interrupted || part1.body.uploadedNow !== 2) {
    throw new Error(`Expected interrupted after 2 sheets, got ${JSON.stringify(part1.body)}`);
  }

  // 2. Resume upload — must skip first 2 and upload remaining 3 (isolating 1 corrupt)
  const part2 = await apiJson<{
    resumed: boolean;
    skippedAlreadyUploaded: number;
    uploadedNow: number;
    isolatedCorrupt: number;
    interrupted: boolean;
  }>(`${HUB_URL}/api/hub/upload-batch`, {
    method: 'POST',
    body: JSON.stringify({
      assessmentServiceUrl: HUB_ASSESS_URL,
      authToken: hubToken,
      batchKey,
      examCycleId,
      shiftId,
      sheets,
    }),
  });
  if (
    !part2.body.resumed ||
    part2.body.skippedAlreadyUploaded !== 2 ||
    part2.body.uploadedNow !== 3 ||
    part2.body.isolatedCorrupt !== 1
  ) {
    throw new Error(`Resume invariant failed: ${JSON.stringify(part2.body)}`);
  }

  // 3. Duplicate batch submission — must skip all 5
  const dup = await apiJson<{ skippedAlreadyUploaded: number; uploadedNow: number }>(
    `${HUB_URL}/api/hub/upload-batch`,
    {
      method: 'POST',
      body: JSON.stringify({
        assessmentServiceUrl: HUB_ASSESS_URL,
        authToken: hubToken,
        batchKey,
        examCycleId,
        shiftId,
        sheets,
      }),
    },
  );
  if (dup.body.skippedAlreadyUploaded !== 5 || dup.body.uploadedNow !== 0) {
    throw new Error(`Duplicate batch invariant failed: ${JSON.stringify(dup.body)}`);
  }

  // 4. Publication gate must be blocked while corrupt sheet is unresolved
  const gateRes = await apiJson<{ data: { canPublish: boolean; unresolvedCount: number } }>(
    `${ASSESS_URL}/api/v1/assessment/publication-gate`,
  );
  if (gateRes.body.data.canPublish || gateRes.body.data.unresolvedCount < 1) {
    throw new Error(`Expected publication gate blocked, got ${JSON.stringify(gateRes.body.data)}`);
  }

  // 5. Resolve all unresolved manual review items as Subject Expert so gate can clear
  const expertLogin = await apiJson<{ data: { token: string } }>(`${APP_URL}/api/v1/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'expert@parikshahub.local', password: 'DemoPassword!2026' }),
  });
  const expertToken = expertLogin.body.data.token;

  const mrRes = await apiJson<{ data: { items: Array<{ id: string }> } }>(`${ASSESS_URL}/api/v1/manual-review`, {
    headers: { authorization: `Bearer ${expertToken}` },
  });
  for (const item of mrRes.body.data.items) {
    await apiJson(`${ASSESS_URL}/api/v1/manual-review/${item.id}/resolve`, {
      method: 'POST',
      headers: { authorization: `Bearer ${expertToken}` },
      body: JSON.stringify({ resolution: 'RESOLVED_INVALID' }),
    });
  }

  console.log(`[Scenario 7] PASS (correlationId=${correlationId}, batchId=${part1.body.batchId})`);
}
