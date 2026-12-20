# ParikshaHub — System Architecture

## 1. High-Level Topology

```text
                        ┌────────────────────────────────────┐
                        │       Web Frontend (apps/web)      │
                        │   React + Vite + TypeScript (SPA)  │
                        └─────────────────┬──────────────────┘
                                          │ HTTPS / REST (JWT)
     ┌──────────────┬──────────────┬──────┴───────┬──────────────┬──────────────┐
     ▼              ▼              ▼              ▼              ▼              ▼
┌─────────┐  ┌──────────┐  ┌────────────┐  ┌───────────┐  ┌──────────┐  ┌─────────────┐
│App Svc  │  │Payment   │  │Exam Ops Svc│  │Assessment │  │Results   │  │Integration  │
│:3001    │  │Svc :3002 │  │:3003       │  │Svc :3004  │  │Svc :3005 │  │Svc :3006    │
└────┬────┘  └────┬─────┘  └─────┬──────┘  └─────┬─────┘  └────┬─────┘  └──────┬──────┘
     │            │              │               │             │               │
     ▼            ▼              ▼               ▼             ▼               ▼
(app_db)     (payment_db)  (exam_ops_db)  (assess_db)    (results_db)    (integ_db)
                   │              │               │             │               │
                   └──────────────┴───────┬───────┴─────────────┴───────────────┘
                                          │
                                          ▼
                            ┌──────────────────────────┐
                            │   RabbitMQ (Topic Exch)  │
                            │  parikshahub.events +DLQ │
                            └─────────────┬────────────┘
                                          │
       ┌──────────────┬──────────────┬────┴──────────┬──────────────┐
       ▼              ▼              ▼               ▼              ▼
┌────────────┐ ┌────────────┐ ┌────────────┐  ┌────────────┐ ┌────────────┐
│Allocation  │ │Admit Card  │ │Scan Ingest │  │Scoring     │ │Notification│
│Worker      │ │Worker      │ │Worker      │  │Worker      │ │Worker      │
└────────────┘ └─────┬──────┘ └─────┬──────┘  └────────────┘ └─────┬──────┘
                     │              │                              │
                     ▼              ▼                              ▼
               ┌────────────────────────┐            ┌───────────────────────────┐
               │   MinIO (S3 Storage)   │            │ External Simulators       │
               │ photos, admit-cards,   │            │ :4001 Payment Gateway     │
               │ answer-sheets          │            │ :4002 SMS Vendor          │
               └────────────────────────┘            │ :4003 WhatsApp Vendor     │
                                                     │ :4004 Scanning Hub        │
                                                     │ :4005 Department Endpoint │
                                                     └───────────────────────────┘
```

## 2. Shared Infrastructure

- **PostgreSQL 16**: Single container hosting 6 isolated databases (`application_db`, `payment_db`, `exam_ops_db`, `assessment_db`, `results_db`, `integration_db`). Each service has its own Prisma schema and migrations.
- **RabbitMQ 3 (Management)**: Durable topic exchange `parikshahub.events`, per-consumer durable queues, retry queues with exponential TTL backoff (`x-dead-letter-exchange`), and dead-letter queues (`*.dlq`). Priority queues (`x-max-priority: 10`) are enabled for `admit-card.generate` so single-candidate photo-update reissues preempt bulk generation.
- **Redis 7**: Caches published candidate result read models (`result:rev:{rev}:cand:{candidateId}`), publication state flag, rate-limit counters, and QR verification tokens.
- **MinIO**: Private S3-compatible buckets (`candidate-photos`, `admit-cards`, `answer-sheets`). Services store only object keys and SHA-256 checksums in PostgreSQL and issue short-lived pre-signed URLs after authorization checks.

## 3. Port Map

| Component                 | Port                         | Responsibility                                                |
| ------------------------- | ---------------------------- | ------------------------------------------------------------- |
| `apps/web`                | `5173` (dev) / `3000` (prod) | Role-based UI                                                 |
| `application-service`     | `3001`                       | Auth, candidate profiles, photos, applications                |
| `payment-service`         | `3002`                       | Fee payments, callbacks, reconciliation, refunds              |
| `exam-operations-service` | `3003`                       | Centres, capacities, allocation, admit cards, QR              |
| `assessment-service`      | `3004`                       | Scan batches, attendance, manual review, keys, scoring        |
| `results-service`         | `3005`                       | Normalisation, merit list, revisions, publication, read model |
| `integration-service`     | `3006`                       | Notification orchestration, department integration            |
| `payment-gateway` sim     | `4001`                       | Simulated payment gateway with fault injection                |
| `sms-vendor` sim          | `4002`                       | 100 msg/s rate-limited SMS sim with 2% silent loss            |
| `whatsapp-vendor` sim     | `4003`                       | WhatsApp sim with delayed receipts                            |
| `scanning-hub` sim        | `4004`                       | Synthetic OMR sheet generator & resumable uploader            |
| `department-endpoint` sim | `4005`                       | Signed webhook receiver with offline/recovery mode            |
| PostgreSQL                | `5432`                       | Isolated service databases                                    |
| Redis                     | `6379`                       | Result cache & rate limiting                                  |
| RabbitMQ                  | `5672` / `15672`             | AMQP broker & management UI                                   |
| MinIO                     | `9000` / `9001`              | S3 object storage & console                                   |

## 4. Monorepo Package Layout

- `packages/shared-types`: Domain enums, RBAC roles, error classes, pagination & API response envelopes, injectable `Clock`.
- `packages/event-contracts`: Zod-validated versioned event schemas (`EventEnvelope<T>`), routing keys, and version coexistence parsers.
- `packages/logging`: Structured JSON logger (`pino`) with automatic `correlationId` propagation and PII redaction.
- `packages/configuration`: Typed environment variable loaders (`zod`), JWT verification middleware, Express error handler, health check helper.
- `packages/testing`: Deterministic PRNG (`mulberry32`), synthetic candidate/centre/sheet generators, and test harness helpers.
