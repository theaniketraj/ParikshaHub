import { describe, expect, it } from 'vitest';
import {
  evaluateCallbackTransition,
  evaluateReconciliationTransition,
} from './payment-state-machine.js';

describe('payment-state-machine', () => {
  it('transitions PENDING -> SUCCESS once and treats duplicate SUCCESS as idempotent no-op', () => {
    const first = evaluateCallbackTransition('PENDING', 'SUCCESS');
    expect(first.nextStatus).toBe('SUCCESS');
    expect(first.changed).toBe(true);
    expect(first.shouldEmitSuccessEvent).toBe(true);

    const duplicate = evaluateCallbackTransition('SUCCESS', 'SUCCESS');
    expect(duplicate.nextStatus).toBe('SUCCESS');
    expect(duplicate.changed).toBe(false);
    expect(duplicate.shouldEmitSuccessEvent).toBe(false);
  });

  it('flags REQUIRES_RECONCILIATION when callback contradicts terminal status', () => {
    const contradiction = evaluateCallbackTransition('SUCCESS', 'FAILED');
    expect(contradiction.nextStatus).toBe('REQUIRES_RECONCILIATION');
    expect(contradiction.changed).toBe(true);
    expect(contradiction.shouldEmitSuccessEvent).toBe(false);
  });

  it('flags REQUIRES_RECONCILIATION when status query contradicts local status', () => {
    const mismatch = evaluateReconciliationTransition('FAILED', 'SUCCESS');
    expect(mismatch.nextStatus).toBe('REQUIRES_RECONCILIATION');
    expect(mismatch.changed).toBe(true);
  });

  it('reconciles PENDING -> SUCCESS when gateway query confirms success', () => {
    const reconciled = evaluateReconciliationTransition('PENDING', 'SUCCESS');
    expect(reconciled.nextStatus).toBe('SUCCESS');
    expect(reconciled.changed).toBe(true);
    expect(reconciled.shouldEmitSuccessEvent).toBe(true);
  });
});
