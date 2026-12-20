import { randomUUID } from 'node:crypto';
import { createSeededRng } from '@parikshahub/testing';

const APP_URL = process.env['APPLICATION_SERVICE_URL'] ?? 'http://localhost:3001';
const RESULTS_URL = process.env['RESULTS_SERVICE_URL'] ?? 'http://localhost:3005';
const INTEG_URL = process.env['INTEGRATION_SERVICE_URL'] ?? 'http://localhost:3006';
const SMS_URL = process.env['SMS_VENDOR_URL'] ?? 'http://localhost:4002';
const DEPT_URL = process.env['DEPARTMENT_ENDPOINT_URL'] ?? 'http://localhost:4005';
const DEPT_WEBHOOK_URL = process.env['DEPARTMENT_WEBHOOK_URL'] ?? 'http://department-endpoint:4005/api/department/webhook';

async function apiJson<T>(url: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(url, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

export async function runScenario16(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc16-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 16] Starting with seed=${seed}, correlationId=${correlationId}`);

  const loginRes = await apiJson<{ data: { token: string } }>(`${APP_URL}/api/v1/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'itops@parikshahub.local', password: 'DemoPassword!2026' }),
  });
  const token = loginRes.body.data.token;

  // Force 100% silent loss on SMS simulator
  await apiJson(`${SMS_URL}/api/sms/faults`, {
    method: 'POST',
    body: JSON.stringify({ silentLossRate: 1.0 }),
  });

  const businessNotificationId = `notif-${correlationId}-${Date.now().toString(36)}`;
  const dispatchRes = await apiJson<{
    data: { primary: { status: string }; fallback: { channel: string; status: string } };
  }>(`${INTEG_URL}/api/v1/notifications/dispatch`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({
      businessNotificationId,
      candidateId: randomUUID(),
      recipient: '+919876543210',
      messageBody: 'Your ParikshaHub result is published.',
      preferredChannel: 'SMS',
    }),
  });

  if (
    dispatchRes.body.data.primary.status !== 'FALLBACK_REQUIRED' ||
    dispatchRes.body.data.fallback.channel !== 'WHATSAPP' ||
    dispatchRes.body.data.fallback.status !== 'DELIVERED'
  ) {
    throw new Error(`SMS -> WhatsApp fallback failed: ${JSON.stringify(dispatchRes.body.data)}`);
  }

  // Duplicate dispatch with same businessNotificationId must not re-send
  const dupRes = await apiJson<{ data: { duplicate?: boolean } }>(
    `${INTEG_URL}/api/v1/notifications/dispatch`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({
        businessNotificationId,
        candidateId: randomUUID(),
        recipient: '+919876543210',
        messageBody: 'Your ParikshaHub result is published.',
        preferredChannel: 'SMS',
      }),
    },
  );
  if (!dupRes.body.data.duplicate) {
    throw new Error('Expected duplicate notification dispatch to be deduplicated');
  }

  // Reset SMS silent loss to 2%
  await apiJson(`${SMS_URL}/api/sms/faults`, {
    method: 'POST',
    body: JSON.stringify({ silentLossRate: 0.02 }),
  });

  console.log(`[Scenario 16] PASS (correlationId=${correlationId}, fallback=WHATSAPP_DELIVERED)`);
}

export async function runScenario17(seed: number): Promise<void> {
  const rng = createSeededRng(seed);
  const correlationId = `sc17-${seed}-${Math.floor(rng() * 1_000_000)}`;
  console.log(`[Scenario 17] Starting with seed=${seed}, correlationId=${correlationId}`);

  const loginRes = await apiJson<{ data: { token: string } }>(`${APP_URL}/api/v1/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'itops@parikshahub.local', password: 'DemoPassword!2026' }),
  });
  const token = loginRes.body.data.token;
  const deptCode = `DEPT-${seed}-${Date.now().toString(36)}`;

  await apiJson(`${INTEG_URL}/api/v1/departments/register`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({
      code: deptCode,
      name: 'State Public Works Department',
      webhookUrl: DEPT_WEBHOOK_URL,
      hmacSecret: 'parikshahub-department-hmac-secret',
    }),
  });

  // Put department offline
  await apiJson(`${DEPT_URL}/api/department/mode`, {
    method: 'POST',
    body: JSON.stringify({ offline: true }),
  });

  // Send 2 signed notifications while offline -> must record FAILED
  for (const ev of ['results.published', 'results.revision_corrected']) {
    const res = await apiJson<{ data: { status: string } }>(`${INTEG_URL}/api/v1/departments/notify`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({
        departmentCode: deptCode,
        eventType: ev,
        payload: { examCycleId: randomUUID(), correlationId },
      }),
    });
    if (res.body.data.status !== 'FAILED') {
      throw new Error(`Expected FAILED while department offline, got ${res.body.data.status}`);
    }
  }

  // Bring department back online & replay missed events
  await apiJson(`${DEPT_URL}/api/department/mode`, {
    method: 'POST',
    body: JSON.stringify({ offline: false }),
  });

  const replayRes = await apiJson<{ data: { replayedAttempted: number; acknowledgedCount: number } }>(
    `${INTEG_URL}/api/v1/departments/${deptCode}/replay`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    },
  );
  if (replayRes.body.data.acknowledgedCount !== 2) {
    throw new Error(`Expected 2 replayed & acknowledged events, got ${JSON.stringify(replayRes.body.data)}`);
  }

  // Also verify results-service lookup works independently
  const meritRes = await apiJson(`${RESULTS_URL}/api/v1/results/merit-list`);
  if (meritRes.status !== 200) {
    throw new Error(`Merit list endpoint failed: ${meritRes.status}`);
  }

  console.log(`[Scenario 17] PASS (correlationId=${correlationId}, replayed=2)`);
}
