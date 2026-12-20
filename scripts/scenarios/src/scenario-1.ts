import { randomUUID } from 'node:crypto';
import { createSeededRng, waitForCondition } from '@parikshahub/testing';

const APP_URL = process.env['APPLICATION_SERVICE_URL'] ?? 'http://localhost:3001';
const PAY_URL = process.env['PAYMENT_SERVICE_URL'] ?? 'http://localhost:3002';
const GW_URL = process.env['PAYMENT_GATEWAY_URL'] ?? 'http://localhost:4001';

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

export async function runScenario1(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const runSuffix = Date.now().toString(36);
  const correlationId = `sc1-${seed}-${Math.floor(rng() * 1_000_000)}-${runSuffix}`;
  const email = `sc1.cand.${seed}.${Math.floor(rng() * 1_000_000)}.${runSuffix}@parikshahub.local`;
  const examCycleId = randomUUID();

  console.log(`[Scenario 1] Starting with seed=${seed}, correlationId=${correlationId}`);

  // 1. Register candidate
  const regRes = await apiJson<{ success: boolean; data: { token: string; user: { candidateId: string } } }>(
    `${APP_URL}/api/v1/auth/register`,
    {
      method: 'POST',
      headers: { 'x-correlation-id': correlationId },
      body: JSON.stringify({
        email,
        password: 'ScenarioPassword!1',
        fullName: 'Scenario One Candidate',
        dateOfBirth: '1998-04-12',
        feeWaiverEligible: false,
      }),
    },
  );
  if (regRes.status !== 201 || !regRes.body.success) {
    throw new Error(`Registration failed: ${JSON.stringify(regRes)}`);
  }
  const token = regRes.body.data.token;

  // 2. Submit exam application (₹500 fee)
  const appRes = await apiJson<{ success: boolean; data: { id: string; feeAmountInPaise: number; paymentStatus: string } }>(
    `${APP_URL}/api/v1/applications`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'x-correlation-id': correlationId },
      body: JSON.stringify({
        examCycleId,
        districtPreferences: ['DIST-01', 'DIST-02', 'DIST-03'],
      }),
    },
  );
  if (appRes.status !== 201 || appRes.body.data.paymentStatus !== 'PENDING') {
    throw new Error(`Application submission failed: ${JSON.stringify(appRes)}`);
  }
  const applicationId = appRes.body.data.id;

  // 3. Configure gateway fault: timeout on initiate + 0 auto callbacks (delayed callback test)
  await apiJson(`${GW_URL}/api/gateway/faults`, {
    method: 'POST',
    body: JSON.stringify({
      duplicateCallbackCount: 0,
      timeoutOnInitiate: true,
      contradictStatusQuery: false,
      defaultOutcome: 'SUCCESS',
    }),
  });

  // 4. Initiate payment (gateway times out -> payment must stay PENDING, never auto-retry charge)
  const idempotencyKey = `idem-${correlationId}`;
  const payRes = await apiJson<{ success: boolean; data: { id: string; status: string } }>(
    `${PAY_URL}/api/v1/payments/initiate`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'x-correlation-id': correlationId },
      body: JSON.stringify({
        applicationId,
        purpose: 'EXAM_FEE',
        amountInPaise: 50_000,
        idempotencyKey,
      }),
    },
  );
  if (payRes.status !== 201 || payRes.body.data.status !== 'PENDING') {
    throw new Error(`Expected PENDING after gateway timeout, got: ${JSON.stringify(payRes)}`);
  }
  const paymentId = payRes.body.data.id;

  // 5. Re-initiating with the same idempotencyKey must return the exact same payment
  const dupInitRes = await apiJson<{ success: boolean; data: { id: string } }>(
    `${PAY_URL}/api/v1/payments/initiate`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'x-correlation-id': correlationId },
      body: JSON.stringify({
        applicationId,
        purpose: 'EXAM_FEE',
        amountInPaise: 50_000,
        idempotencyKey,
      }),
    },
  );
  if (dupInitRes.body.data.id !== paymentId) {
    throw new Error(`Idempotency key violation: expected ${paymentId}, got ${dupInitRes.body.data.id}`);
  }

  // 6. Trigger 3 duplicate delayed SUCCESS callbacks from gateway simulator
  const cbRes = await apiJson<{ dispatched: number }>(`${GW_URL}/api/gateway/orders/${paymentId}/trigger-callback`, {
    method: 'POST',
    body: JSON.stringify({ status: 'SUCCESS', count: 3, delayMs: 25 }),
  });
  if (cbRes.status !== 200 || cbRes.body.dispatched !== 3) {
    throw new Error(`Failed triggering duplicate callbacks: ${JSON.stringify(cbRes)}`);
  }

  // 7. Wait for application-service to consume payment.succeeded via RabbitMQ outbox
  await waitForCondition(
    async () => {
      const check = await apiJson<{ success: boolean; data: { paymentStatus: string; status: string } }>(
        `${APP_URL}/api/v1/applications/${applicationId}`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      return check.body.data.paymentStatus === 'PAID' && check.body.data.status === 'CONFIRMED';
    },
    { timeoutMs: 15_000, label: 'Application confirmed after payment.succeeded' },
  );

  // 8. Verify ledger & single payment invariant
  const ledgerRes = await apiJson<{
    success: boolean;
    data: { payment: { status: string }; entries: Array<{ eventType: string }> };
  }>(`${PAY_URL}/api/v1/payments/${paymentId}/ledger`, {
    headers: { authorization: `Bearer ${token}` },
  });

  const entries = ledgerRes.body.data.entries;
  const successTransitions = entries.filter((e) => e.eventType === 'CALLBACK_SUCCESS');
  const ignoredCallbacks = entries.filter((e) => e.eventType === 'CALLBACK_IGNORED');
  if (successTransitions.length !== 1 || ignoredCallbacks.length !== 2) {
    throw new Error(
      `Expected 1 CALLBACK_SUCCESS and 2 CALLBACK_IGNORED, got ${successTransitions.length} / ${ignoredCallbacks.length}`,
    );
  }

  // 9. Reset gateway fault config & verify attempting a second EXAM_FEE payment is rejected
  await apiJson(`${GW_URL}/api/gateway/faults`, {
    method: 'POST',
    body: JSON.stringify({ timeoutOnInitiate: false, duplicateCallbackCount: 1 }),
  });

  const secondPayRes = await apiJson<{ success: boolean; error?: { code: string } }>(
    `${PAY_URL}/api/v1/payments/initiate`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'x-correlation-id': correlationId },
      body: JSON.stringify({
        applicationId,
        purpose: 'EXAM_FEE',
        amountInPaise: 50_000,
        idempotencyKey: `idem-second-${correlationId}`,
      }),
    },
  );
  if (secondPayRes.status !== 409) {
    throw new Error(`Expected 409 Conflict for second EXAM_FEE payment, got ${secondPayRes.status}`);
  }

  console.log(`[Scenario 1] PASS (correlationId=${correlationId}, paymentId=${paymentId}, applicationId=${applicationId})`);
}
