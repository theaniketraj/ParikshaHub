# ParikshaHub — Event Catalogue & Messaging Topology

## 1. Exchanges & Queues

- **Primary Exchange**: `parikshahub.events` (`topic`, durable)
- **Retry Exchange**: `parikshahub.retry` (`direct`, durable, per-queue TTL exponential backoff `1s -> 2s -> 4s -> 8s -> 16s`, max 5 retries)
- **Dead-Letter Exchange**: `parikshahub.dlq` (`direct`, durable, routes to `<queue>.dlq`)

## 2. Event Envelope (`v1`)

All events conform to `EventEnvelopeSchema` (`@parikshahub/event-contracts`):

- `eventId` (UUID)
- `eventType` (string)
- `eventVersion` (integer >= 1)
- `occurredAt` (ISO-8601 datetime)
- `correlationId` (string)
- `causationId` (optional string)
- `aggregateId` (string)
- `payload` (object)

## 3. Producer / Consumer Matrix

| Event Type                      | Version | Producer                  | Consumers                                       | Routing Key                     | Idempotency Key                                     |
| ------------------------------- | ------- | ------------------------- | ----------------------------------------------- | ------------------------------- | --------------------------------------------------- |
| `application.submitted`         | 1       | `application-service`     | Future analytics/audit                          | `application.submitted`         | `(eventId, consumerName)`                           |
| `application.photo_updated`     | 1       | `application-service`     | `exam-operations-service` (priority 10 reissue) | `application.photo_updated`     | `(eventId, consumerName)`                           |
| `payment.succeeded`             | 1       | `payment-service`         | `application-service`                           | `payment.succeeded`             | `(eventId, consumerName)`                           |
| `payment.refund_completed`      | 1       | `payment-service`         | Audit / Integration                             | `payment.refund_completed`      | `(eventId, consumerName)`                           |
| `exam_ops.seat_allocated`       | 1       | `exam-operations-service` | Audit                                           | `exam_ops.seat_allocated`       | `(eventId, consumerName)`                           |
| `exam_ops.admit_card_requested` | 1       | `exam-operations-service` | `admit-card-worker` (`x-max-priority: 10`)      | `admit_card.generate`           | `(eventId, consumerName)`                           |
| `exam_ops.admit_card_generated` | 1       | `admit-card-worker`       | Audit / Notification                            | `exam_ops.admit_card_generated` | `(eventId, consumerName)`                           |
| `exam_ops.centre_cancelled`     | 1       | `exam-operations-service` | `integration-service`                           | `exam_ops.centre_cancelled`     | `(eventId, consumerName)`                           |
| `assessment.answer_key_revised` | 1       | `assessment-service`      | `payment-service` (₹100 objection refunds)      | `assessment.answer_key_revised` | `(eventId, consumerName)` + `refunds(objection_id)` |
| `assessment.scoring_requested`  | 1       | `assessment-service`      | `scoring-worker`                                | `scoring.requested`             | `candidate_scores(scoring_run_id, candidate_id)`    |
| `assessment.scoring_completed`  | 1       | `scoring-worker`          | Results / Audit                                 | `assessment.scoring_completed`  | `(eventId, consumerName)`                           |
| `results.published`             | 1       | `results-service`         | `integration-service`                           | `results.published`             | `(eventId, consumerName)`                           |

## 4. Compatibility Policy

`parseEventEnvelope()` validates the envelope strictly and validates known `eventType` + `eventVersion` payloads. Additive fields or newer minor versions are tolerated without breaking older consumers.
