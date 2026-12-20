import { describe, expect, it } from 'vitest';
import { BusinessRuleError, ControllableClock } from './index.js';

describe('ControllableClock', () => {
  it('returns deterministic time and advances accurately', () => {
    const start = new Date('2026-12-19T10:00:00.000Z');
    const clock = new ControllableClock(start);
    expect(clock.now().toISOString()).toBe('2026-12-19T10:00:00.000Z');

    clock.advanceByMs(60_000);
    expect(clock.now().toISOString()).toBe('2026-12-19T10:01:00.000Z');
  });
});

describe('AppError', () => {
  it('sets operational metadata and status code', () => {
    const err = new BusinessRuleError('Cannot publish while reviews pending', { pending: 3 });
    expect(err.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(err.statusCode).toBe(422);
    expect(err.details).toEqual({ pending: 3 });
  });
});
