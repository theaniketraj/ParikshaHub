import { randomUUID } from 'node:crypto';
import { createSeededRng, waitForCondition } from '@parikshahub/testing';

const APP_URL = process.env['APPLICATION_SERVICE_URL'] ?? 'http://localhost:3001';
const PAY_URL = process.env['PAYMENT_SERVICE_URL'] ?? 'http://localhost:3002';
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

export async function runScenario10(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc10-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 10] Starting with seed=${seed}, correlationId=${correlationId}`);

  // 1. Register a candidate who will file an objection
  const candReg = await apiJson<{ data: { token: string; user: { candidateId: string } } }>(
    `${APP_URL}/api/v1/auth/register`,
    {
      method: 'POST',
      body: JSON.stringify({
        email: `sc10.cand.${Date.now().toString(36)}@parikshahub.local`,
        password: 'ScenarioPassword!10',
        fullName: 'Scenario 10 Candidate',
        dateOfBirth: '1998-06-15',
      }),
    },
  );
  const candToken = candReg.body.data.token;
  const candidateId = candReg.body.data.user.candidateId;

  const expertLogin = await apiJson<{ data: { token: string } }>(`${APP_URL}/api/v1/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'expert@parikshahub.local', password: 'DemoPassword!2026' }),
  });
  const expertToken = expertLogin.body.data.token;

  const hubLogin = await apiJson<{ data: { token: string } }>(`${APP_URL}/api/v1/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'scanhub@parikshahub.local', password: 'DemoPassword!2026' }),
  });
  const hubToken = hubLogin.body.data.token;

  const examCycleId = randomUUID();
  const shiftId = randomUUID();

  // 2. Upload 3 readable answer sheets (candidate answered A, D, C)
  await apiJson(`${HUB_URL}/api/hub/upload-batch`, {
    method: 'POST',
    body: JSON.stringify({
      assessmentServiceUrl: HUB_ASSESS_URL,
      authToken: hubToken,
      batchKey: `batch-sc10-${Date.now().toString(36)}`,
      examCycleId,
      shiftId,
      sheets: [
        { sheetKey: 'S1', candidateId, responses: ['A', 'D', 'C'], corrupt: false },
        { sheetKey: 'S2', candidateId: randomUUID(), responses: ['A', 'B', 'C'], corrupt: false },
        { sheetKey: 'S3', candidateId: randomUUID(), responses: ['B', 'B', 'C'], corrupt: false },
      ],
    }),
  });

  // 3. Create Provisional Answer Key v1 (Q1=A, Q2=B, Q3=C) & run initial scoring
  const key1Res = await apiJson<{ data: { answerKey: { id: string } } }>(`${ASSESS_URL}/api/v1/answer-keys`, {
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
  const key1Id = key1Res.body.data.answerKey.id;

  const run1Res = await apiJson<{ data: { id: string } }>(`${ASSESS_URL}/api/v1/scoring-runs`, {
    method: 'POST',
    headers: { authorization: `Bearer ${expertToken}` },
    body: JSON.stringify({ examCycleId, shiftId, answerKeyVersionId: key1Id }),
  });

  await waitForCondition(
    async () => {
      const r = await apiJson<{ data: { status: string } }>(`${ASSESS_URL}/api/v1/scoring-runs/${run1Res.body.data.id}`, {
        headers: { authorization: `Bearer ${expertToken}` },
      });
      return r.body.data.status === 'COMPLETED';
    },
    { timeoutMs: 15_000, label: 'Initial scoring run completed' },
  );

  // 4. Candidate pays ₹100 objection fee & files objection on Q2
  const payRes = await apiJson<{ data: { id: string } }>(`${PAY_URL}/api/v1/payments/initiate`, {
    method: 'POST',
    headers: { authorization: `Bearer ${candToken}` },
    body: JSON.stringify({
      applicationId: randomUUID(),
      purpose: 'OBJECTION_FEE',
      amountInPaise: 10_000,
      idempotencyKey: `obj-pay-${correlationId}-${Date.now().toString(36)}`,
    }),
  });
  const paymentId = payRes.body.data.id;

  await waitForCondition(
    async () => {
      const l = await apiJson<{ data: { payment: { status: string } } }>(`${PAY_URL}/api/v1/payments/${paymentId}/ledger`, {
        headers: { authorization: `Bearer ${candToken}` },
      });
      return l.body.data.payment.status === 'SUCCESS';
    },
    { timeoutMs: 10_000, label: 'Objection fee payment settled' },
  );

  await apiJson(`${ASSESS_URL}/api/v1/objections`, {
    method: 'POST',
    headers: { authorization: `Bearer ${candToken}` },
    body: JSON.stringify({
      examCycleId,
      shiftId,
      questionNumber: 2,
      paymentId,
      claimText: 'Option D is the correct answer for Q2',
    }),
  });

  // 5. Subject Expert publishes Revised Key v2 changing Q2 -> D
  const key2Res = await apiJson<{
    data: { affectedQuestions: number[]; upheldObjectionCount: number; scoringRunId: string };
  }>(`${ASSESS_URL}/api/v1/answer-keys`, {
    method: 'POST',
    headers: { authorization: `Bearer ${expertToken}` },
    body: JSON.stringify({
      examCycleId,
      shiftId,
      status: 'REVISED',
      questions: [
        { questionNumber: 1, correctOptions: ['A'], isDropped: false },
        { questionNumber: 2, correctOptions: ['D'], isDropped: false },
        { questionNumber: 3, correctOptions: ['C'], isDropped: false },
      ],
    }),
  });

  if (key2Res.body.data.upheldObjectionCount !== 1 || !key2Res.body.data.scoringRunId) {
    throw new Error(`Expected 1 upheld objection and new scoring run: ${JSON.stringify(key2Res.body.data)}`);
  }

  // 6. Wait for automatic re-scoring run to complete
  await waitForCondition(
    async () => {
      const r = await apiJson<{ data: { status: string } }>(
        `${ASSESS_URL}/api/v1/scoring-runs/${key2Res.body.data.scoringRunId}`,
        { headers: { authorization: `Bearer ${expertToken}` } },
      );
      return r.body.data.status === 'COMPLETED';
    },
    { timeoutMs: 15_000, label: 'Re-scoring run completed' },
  );

  // 7. Verify candidate's new score is 3.00 (A, D, C all correct) and payment is REFUNDED
  const scoresRes = await apiJson<{ data: { items: Array<{ candidateId: string; rawMarks: string }> } }>(
    `${ASSESS_URL}/api/v1/scores/shift/${shiftId}`,
  );
  const candScore = scoresRes.body.data.items.find((s) => s.candidateId === candidateId);
  if (candScore?.rawMarks !== '3.00') {
    throw new Error(`Expected candidate re-scored marks '3.00', got ${JSON.stringify(candScore)}`);
  }

  await waitForCondition(
    async () => {
      const ledgerRes = await apiJson<{ data: { payment: { status: string } } }>(
        `${PAY_URL}/api/v1/payments/${paymentId}/ledger`,
        { headers: { authorization: `Bearer ${candToken}` } },
      );
      return ledgerRes.body.data.payment.status === 'REFUNDED';
    },
    { timeoutMs: 15_000, label: 'Objection refund completed via RabbitMQ' },
  );

  console.log(`[Scenario 10] PASS (correlationId=${correlationId}, rawMarks=${candScore.rawMarks}, refund=REFUNDED)`);
}
