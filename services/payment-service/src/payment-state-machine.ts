export type PaymentStatus =
  | 'INITIATED'
  | 'PENDING'
  | 'SUCCESS'
  | 'FAILED'
  | 'REFUND_PENDING'
  | 'REFUNDED'
  | 'REQUIRES_RECONCILIATION';

export type GatewayOutcome = 'PENDING' | 'SUCCESS' | 'FAILED';

export interface TransitionResult {
  nextStatus: PaymentStatus;
  changed: boolean;
  shouldEmitSuccessEvent: boolean;
  reason: string;
}

/**
 * Precedence policy for gateway callbacks:
 * - Terminal REFUNDED / REFUND_PENDING are never overwritten by delayed callbacks.
 * - Duplicate SUCCESS or FAILED callbacks are idempotent no-ops.
 * - Contradictory terminal outcomes (e.g. SUCCESS followed by FAILED, or FAILED followed by SUCCESS)
 *   transition to REQUIRES_RECONCILIATION so Finance can investigate instead of last-write-wins.
 */
export function evaluateCallbackTransition(
  currentStatus: PaymentStatus,
  callbackOutcome: Exclude<GatewayOutcome, 'PENDING'>,
): TransitionResult {
  if (currentStatus === 'REFUNDED' || currentStatus === 'REFUND_PENDING') {
    return {
      nextStatus: currentStatus,
      changed: false,
      shouldEmitSuccessEvent: false,
      reason: 'Terminal refund state is immutable',
    };
  }

  if (currentStatus === 'REQUIRES_RECONCILIATION') {
    return {
      nextStatus: 'REQUIRES_RECONCILIATION',
      changed: false,
      shouldEmitSuccessEvent: false,
      reason: 'Already flagged for manual reconciliation',
    };
  }

  if (currentStatus === callbackOutcome) {
    return {
      nextStatus: currentStatus,
      changed: false,
      shouldEmitSuccessEvent: false,
      reason: 'Duplicate identical callback ignored idempotently',
    };
  }

  if (
    (currentStatus === 'SUCCESS' && callbackOutcome === 'FAILED') ||
    (currentStatus === 'FAILED' && callbackOutcome === 'SUCCESS')
  ) {
    return {
      nextStatus: 'REQUIRES_RECONCILIATION',
      changed: true,
      shouldEmitSuccessEvent: false,
      reason: `Contradictory callback '${callbackOutcome}' received while in '${currentStatus}'`,
    };
  }

  return {
    nextStatus: callbackOutcome,
    changed: true,
    shouldEmitSuccessEvent: callbackOutcome === 'SUCCESS',
    reason: `Transitioned from ${currentStatus} to ${callbackOutcome} via gateway callback`,
  };
}

/**
 * Precedence policy for active gateway status reconciliation:
 * - If local state is INITIATED or PENDING, accept terminal gateway status.
 * - If local state is SUCCESS/FAILED and gateway status disagrees, flag REQUIRES_RECONCILIATION.
 */
export function evaluateReconciliationTransition(
  currentStatus: PaymentStatus,
  gatewayStatus: GatewayOutcome,
): TransitionResult {
  if (currentStatus === 'REFUNDED' || currentStatus === 'REFUND_PENDING') {
    return {
      nextStatus: currentStatus,
      changed: false,
      shouldEmitSuccessEvent: false,
      reason: 'Terminal refund state is immutable',
    };
  }

  if (gatewayStatus === 'PENDING') {
    return {
      nextStatus: currentStatus,
      changed: false,
      shouldEmitSuccessEvent: false,
      reason: 'Gateway still pending',
    };
  }

  if (currentStatus === gatewayStatus) {
    return {
      nextStatus: currentStatus,
      changed: false,
      shouldEmitSuccessEvent: false,
      reason: 'Gateway status matches local state',
    };
  }

  if (currentStatus === 'INITIATED' || currentStatus === 'PENDING') {
    return {
      nextStatus: gatewayStatus,
      changed: true,
      shouldEmitSuccessEvent: gatewayStatus === 'SUCCESS',
      reason: `Reconciled ${currentStatus} -> ${gatewayStatus} from gateway status query`,
    };
  }

  return {
    nextStatus: 'REQUIRES_RECONCILIATION',
    changed: true,
    shouldEmitSuccessEvent: false,
    reason: `Reconciliation mismatch: local=${currentStatus}, gateway=${gatewayStatus}`,
  };
}
