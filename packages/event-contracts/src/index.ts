import { z } from 'zod';

export const PARIKSHAHUB_EVENTS_EXCHANGE = 'parikshahub.events';
export const PARIKSHAHUB_RETRY_EXCHANGE = 'parikshahub.retry';
export const PARIKSHAHUB_DLQ_EXCHANGE = 'parikshahub.dlq';

export const EventEnvelopeSchema = z.object({
  eventId: z.string().uuid(),
  eventType: z.string().min(1),
  eventVersion: z.number().int().positive(),
  occurredAt: z.string().datetime(),
  correlationId: z.string().min(1),
  causationId: z.string().min(1).optional(),
  aggregateId: z.string().min(1),
  payload: z.record(z.unknown()),
});

export type EventEnvelope<TPayload extends Record<string, unknown> = Record<string, unknown>> = {
  eventId: string;
  eventType: string;
  eventVersion: number;
  occurredAt: string;
  correlationId: string;
  causationId?: string;
  aggregateId: string;
  payload: TPayload;
};

// --- Domain Event Payloads ---

export const ApplicationSubmittedPayloadV1 = z.object({
  applicationId: z.string().uuid(),
  candidateId: z.string().uuid(),
  examCycleId: z.string().uuid(),
  feeWaiverEligible: z.boolean(),
  feeAmountInPaise: z.number().int().nonnegative(),
  districtPreferences: z.array(z.string().min(1)).length(3),
  requiresGroundFloor: z.boolean(),
  requiresScribe: z.boolean(),
  appliedAt: z.string().datetime(),
});

export const ApplicationPhotoUpdatedPayloadV1 = z.object({
  applicationId: z.string().uuid(),
  candidateId: z.string().uuid(),
  photoObjectKey: z.string().min(1),
  updatedAt: z.string().datetime(),
});

export const PaymentSucceededPayloadV1 = z.object({
  paymentId: z.string().uuid(),
  applicationId: z.string().uuid(),
  candidateId: z.string().uuid(),
  purpose: z.enum(['EXAM_FEE', 'OBJECTION_FEE']),
  amountInPaise: z.number().int().positive(),
  gatewayRef: z.string().min(1),
  settledAt: z.string().datetime(),
});

export const RefundCompletedPayloadV1 = z.object({
  refundId: z.string().uuid(),
  objectionId: z.string().uuid(),
  candidateId: z.string().uuid(),
  amountInPaise: z.number().int().positive(),
  refundedAt: z.string().datetime(),
});

export const SeatAllocatedPayloadV1 = z.object({
  allocationRunId: z.string().uuid(),
  candidateId: z.string().uuid(),
  applicationId: z.string().uuid(),
  centreId: z.string().uuid(),
  shiftId: z.string().uuid(),
  seatNumber: z.string().min(1),
});

export const CentreCancelledPayloadV1 = z.object({
  centreId: z.string().uuid(),
  reason: z.string().min(1),
  affectedCandidateIds: z.array(z.string().uuid()),
  cancelledAt: z.string().datetime(),
});

export const AdmitCardGeneratedPayloadV1 = z.object({
  admitCardId: z.string().uuid(),
  candidateId: z.string().uuid(),
  version: z.number().int().positive(),
  objectKey: z.string().min(1),
});

export const AnswerKeyRevisedPayloadV1 = z.object({
  examCycleId: z.string().uuid(),
  shiftId: z.string().uuid(),
  answerKeyVersionId: z.string().uuid(),
  versionNumber: z.number().int().positive(),
  affectedQuestionNumbers: z.array(z.number().int().positive()),
  upheldObjectionIds: z.array(z.string().uuid()),
});

export const ScoringCompletedPayloadV1 = z.object({
  scoringRunId: z.string().uuid(),
  examCycleId: z.string().uuid(),
  shiftId: z.string().uuid(),
  answerKeyVersionId: z.string().uuid(),
  scoredCount: z.number().int().nonnegative(),
  unresolvedManualReviewCount: z.number().int().nonnegative(),
});

export const ResultPublishedPayloadV1 = z.object({
  revisionId: z.string().uuid(),
  revisionNumber: z.number().int().positive(),
  examCycleId: z.string().uuid(),
  publishedAt: z.string().datetime(),
  affectedCandidateCount: z.number().int().nonnegative(),
  isCorrection: z.boolean(),
});

export const EVENT_SCHEMAS = {
  'application.submitted': { 1: ApplicationSubmittedPayloadV1 },
  'application.photo_updated': { 1: ApplicationPhotoUpdatedPayloadV1 },
  'payment.succeeded': { 1: PaymentSucceededPayloadV1 },
  'payment.refund_completed': { 1: RefundCompletedPayloadV1 },
  'exam_ops.seat_allocated': { 1: SeatAllocatedPayloadV1 },
  'exam_ops.centre_cancelled': { 1: CentreCancelledPayloadV1 },
  'exam_ops.admit_card_generated': { 1: AdmitCardGeneratedPayloadV1 },
  'assessment.answer_key_revised': { 1: AnswerKeyRevisedPayloadV1 },
  'assessment.scoring_completed': { 1: ScoringCompletedPayloadV1 },
  'results.published': { 1: ResultPublishedPayloadV1 },
} as const;

export type KnownEventType = keyof typeof EVENT_SCHEMAS;

/**
 * Validates an incoming raw message against EventEnvelopeSchema and, if known,
 * validates its versioned payload. Supports version coexistence by falling back
 * to the envelope-validated payload when a newer minor/additive version is received
 * or using explicit version upcasters registered in the consumer.
 */
export function parseEventEnvelope(raw: unknown): EventEnvelope {
  const envelope = EventEnvelopeSchema.parse(raw);
  const versions = (EVENT_SCHEMAS as Record<string, Record<number, z.ZodTypeAny>>)[envelope.eventType];
  if (versions) {
    const schema = versions[envelope.eventVersion];
    if (schema) {
      schema.parse(envelope.payload);
    }
  }
  return envelope as EventEnvelope;
}
