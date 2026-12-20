import { describe, expect, it } from 'vitest';
import { signDepartmentBody } from './routes.js';

describe('signDepartmentBody', () => {
  it('produces deterministic HMAC-SHA256 signatures and detects tampering', () => {
    const payload = {
      messageId: '11111111-1111-4111-8111-111111111111',
      sequenceNumber: 1,
      eventType: 'results.published',
      payload: { examCycleId: '22222222-2222-4222-8222-222222222222' },
    };
    const sig1 = signDepartmentBody(payload, 'secret-key');
    const sig2 = signDepartmentBody(payload, 'secret-key');
    const tampered = signDepartmentBody({ ...payload, sequenceNumber: 2 }, 'secret-key');

    expect(sig1).toBe(sig2);
    expect(sig1).not.toBe(tampered);
  });
});
