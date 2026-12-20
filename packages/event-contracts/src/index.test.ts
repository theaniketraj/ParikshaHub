import { describe, expect, it } from 'vitest';
import { parseEventEnvelope } from './index.js';

describe('parseEventEnvelope', () => {
  it('validates a known v1 event envelope and payload', () => {
    const parsed = parseEventEnvelope({
      eventId: '11111111-1111-4111-8111-111111111111',
      eventType: 'payment.succeeded',
      eventVersion: 1,
      occurredAt: '2026-12-19T12:00:00.000Z',
      correlationId: 'corr-123',
      aggregateId: '22222222-2222-4222-8222-222222222222',
      payload: {
        paymentId: '22222222-2222-4222-8222-222222222222',
        applicationId: '33333333-3333-4333-8333-333333333333',
        candidateId: '44444444-4444-4444-8444-444444444444',
        purpose: 'EXAM_FEE',
        amountInPaise: 50000,
        gatewayRef: 'gw-ref-1',
        settledAt: '2026-12-19T12:00:00.000Z',
      },
    });

    expect(parsed.eventType).toBe('payment.succeeded');
    expect(parsed.eventVersion).toBe(1);
  });

  it('rejects invalid payload for a known v1 event', () => {
    expect(() =>
      parseEventEnvelope({
        eventId: '11111111-1111-4111-8111-111111111111',
        eventType: 'payment.succeeded',
        eventVersion: 1,
        occurredAt: '2026-12-19T12:00:00.000Z',
        correlationId: 'corr-123',
        aggregateId: '22222222-2222-4222-8222-222222222222',
        payload: {
          amountInPaise: -10,
        },
      }),
    ).toThrow();
  });

  it('allows forward-compatible unknown event versions if envelope is valid', () => {
    const parsed = parseEventEnvelope({
      eventId: '11111111-1111-4111-8111-111111111111',
      eventType: 'payment.succeeded',
      eventVersion: 2,
      occurredAt: '2026-12-19T12:00:00.000Z',
      correlationId: 'corr-123',
      aggregateId: '22222222-2222-4222-8222-222222222222',
      payload: {
        paymentId: '22222222-2222-4222-8222-222222222222',
        newV2Field: 'extra',
      },
    });
    expect(parsed.eventVersion).toBe(2);
  });
});
