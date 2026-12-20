# ParikshaHub — Solution Specification & Engineering Decisions

## 1. Requirements Extracted from Specification

ParikshaHub is a distributed examination and recruitment management platform for a state recruitment board supporting:

- **Scale**: ~9 lakh (900,000) applicants, ~3,200 government posts annually, 450 examination centres, 30 districts, 3 shifts across 2 examination days, 150 questions per shift.
- **Fees & Waivers**: ₹500 examination fee with full fee waivers for eligible applicants; ₹100 objection fee refunded on upheld objections.
- **Lifecycle**:
  1. Candidate registration, profile, photograph upload, 3 district preferences, accessibility flags (ground-floor, scribe), fee-waiver eligibility.
  2. Payment collection, idempotent callbacks, gateway reconciliation, refunds, auditable financial ledger.
  3. Deterministic centre/shift seat allocation, centre cancellation & targeted reallocation, versioned PDF admit cards with QR verification, priority reissue on photo update.
  4. Scanning hub ingestion (chunked/resumable upload to MinIO, checksum deduplication, corrupt image isolation), attendance reconciliation, manual review queue with publication gate.
  5. Versioned answer keys (provisional, objection window, revised, multiple correct options, dropped questions), restartable re-scoring with provenance.
  6. Deterministic decimal normalisation, merit list ranking, immutable numbered result revisions, scheduled atomic publication, independent cached result read model.
  7. Multi-channel candidate notifications (SMS + WhatsApp simulators with fault injection & fallback) and signed, replayable recruiting department notifications (~40 departments).
  8. Role-based web interface for all 9 operational/candidate roles, plus CLI scenario runner (`pnpm scenario run <id|all> --seed <n>`) and k6 load tests.

---

## 2. Ambiguities, Conflicts & Engineering Decisions

| Area | Ambiguity / Conflict | Decision & Assumption |
| --- | --- | --- |
| **PostgreSQL Topology** | Logical isolation requires each service to own its database, while local Docker Compose must start cleanly on a developer laptop. | Use one PostgreSQL 16 container initialized with 6 separate databases (`application_db`, `payment_db`, `exam_ops_db`, `assessment_db`, `results_db`, `integration_db`) and distinct least-privilege credentials/connection strings per service. No service ever queries another service's database. |
| **Authentication & Roles** | `handoff.md` allows centrally issued JWTs with per-service RBAC enforcement. | `application-service` acts as the identity provider (issuing HS256/RS256 JWTs with `sub`, `role`, `candidateId`, `departmentId` claims). All other services verify JWTs locally using shared public key / secret via `@parikshahub/configuration` without calling `application-service` on every request. |
| **Payment Reconciliation Precedence** | Gateway callbacks and status-query endpoints may disagree or arrive out of order. | Precedence policy: (1) Terminal `REFUNDED` is immutable; (2) `SUCCESS` from a verified status-query overrides `PENDING`/`INITIATED`; (3) If a callback reports `SUCCESS` while status-query reports `FAILED` (or vice-versa), transition to `REQUIRES_RECONCILIATION` and emit an alert/audit entry for Finance rather than silently picking the latest message. |
| **Deterministic Seat Allocation Order** | Candidates provide 3 district preferences and have an application timestamp + accessibility needs. | Process candidates in strict ascending order of `(appliedAt, candidateId)`. For each candidate, iterate preferences `1 -> 2 -> 3`. Within a district, select centres ordered by `(centreCode, shiftCode)` that have remaining capacity and satisfy all accessibility constraints (`requiresGroundFloor`, `requiresScribe`). Input snapshot is persisted in `allocation_runs` so re-runs on the same snapshot produce byte-identical output. |
| **Normalisation Precision & Edge Cases** | Formula `normalised = (raw - shift_mean) / shift_sd * overall_sd + overall_mean` rounded to 2 decimal places. | Use population standard deviation ($\sigma = \sqrt{\frac{1}{N}\sum (x_i - \mu)^2}$) over all scored, non-absent candidates in the shift / overall exam. Use `decimal.js` with 20 significant digits for intermediate arithmetic and `ROUND_HALF_UP` to 2 decimal places at the final step. If `shift_sd == 0` (all candidates in a shift have identical raw score), `(raw - shift_mean) / shift_sd` is defined as `0`, yielding `overall_mean` rounded to 2 decimal places. |
| **Merit List Tie Policy** | Rank by (1) higher normalised marks, (2) fewer wrong answers, (3) earlier date of birth. | Candidates equal on all three criteria share the exact same `meritRank` (standard competition ranking: 1, 1, 3). `candidateId` ascending is used solely as a deterministic display/pagination tie-breaker and is never stored as a merit difference. |
| **Result Publication Clock** | Results must only become accessible at the announced publication time, even under clock testing. | Introduce an injectable `Clock` interface (`SystemClock` in production, `ControllableClock` in test/scenario mode via admin/test endpoint or env) in `results-service`. Publication activation is atomic in PostgreSQL (`result_publication_state` single-row lock + Redis cache invalidation/warm). |
| **SMS 30-Minute Window vs. 100 msg/s** | 900,000 SMS at 100 msg/s = 150 minutes, exceeding 30 minutes. | Notification orchestrator dispatches via WhatsApp (higher simulated throughput) in parallel/primary for opted-in candidates and reserves SMS for non-WhatsApp or fallback, documenting that 900k SMS-only in 30m is physically impossible at 100 msg/s without multi-vendor horizontal scaling. |
| **Local Scale vs. 9-Lakh Stress** | Running 900k rows through HTTP/RabbitMQ in a 10-second local scenario would time out. | Parameterize dataset scale (`--scale small / medium / full` or `--count N`). Scenarios 1, 4, 7, 10 run realistic asynchronous flows against live services/queues at configurable scale, while Scenario 2 includes a dedicated 900,000-candidate deterministic allocation stress test. |

---

## 3. Service Responsibilities & Database Ownership

1. **Application Service (`application_db`)**: Users, JWT auth, candidate profiles, photo metadata (binary in MinIO), exam applications, 3 district preferences, accessibility flags, fee-waiver claims.
2. **Payment Service (`payment_db`)**: Payment intents, state machine (`INITIATED`, `PENDING`, `SUCCESS`, `FAILED`, `REFUND_PENDING`, `REFUNDED`, `REQUIRES_RECONCILIATION`), idempotency keys, financial ledger, objection refunds.
3. **Exam Operations Service (`exam_ops_db`)**: Districts, centres, shift capacities, accessibility attributes, allocation runs & snapshots, seat allocations, centre cancellations, admit-card versions & QR verification tokens.
4. **Assessment Service (`assessment_db`)**: Scanning hubs, upload sessions & chunks, answer-sheet metadata (binaries in MinIO), checksum deduplication, attendance records, manual review queue, versioned answer keys, objections, scoring runs & score provenance.
5. **Results Service (`results_db`)**: Normalisation runs, merit lists, immutable numbered result revisions, publication schedule & authoritative publication state, pre-computed candidate result read model (synced to Redis).
6. **Integration & Notification Service (`integration_db`)**: Notification jobs, channel state (`PENDING`, `ACCEPTED`, `DELIVERED`, `FAILED`, `UNKNOWN`, `FALLBACK_REQUIRED`), fallback orchestration, department endpoints, HMAC-SHA256 signed payloads, delivery acks, sequence numbers & replay log.

---

## 4. Data Integrity, Idempotency & Invariant Enforcement

- **Transactional Outbox**: Every service writes domain mutations and `outbox_events` rows in the same PostgreSQL `SERIALIZABLE` or `READ COMMITTED` transaction. Outbox publishers poll unpublished rows (`FOR UPDATE SKIP LOCKED`) and publish to RabbitMQ with `persistent: true` and publisher confirms.
- **Idempotent Consumers**: Every consumer maintains a `processed_events(event_id, consumer_name, processed_at)` table with a primary key on `(event_id, consumer_name)`. Duplicate deliveries are acknowledged and skipped atomically.
- **Financial Invariants**: Unique partial index on `payments(application_id) WHERE status = 'SUCCESS' AND purpose = 'EXAM_FEE'`; unique constraint on `refunds(objection_id)`; append-only `financial_ledger`.
- **Allocation Invariants**: Unique active seat per candidate (`UNIQUE (candidate_id) WHERE status = 'ACTIVE'`); `centre_shift_capacities` updated atomically with `CHECK (allocated_count <= total_capacity)`.
- **Publication Gate**: `results-service` cannot transition a revision to `PUBLISHED` unless `assessment-service` has emitted `ScoringCompleted` with `unresolvedManualReviewCount === 0`.

---

## 5. Scenario Completion Matrix

Tracked live in [Scenario Matrix](scenario-matrix.md)

---

## 6. Known Limitations (Initial Baseline)

- Public cloud deployment URL and walkthrough video link are pending Milestone 7.
- OCR is simulated from synthetic OMR sheet payloads generated by the scanning-hub simulator rather than running a full computer-vision model, while preserving real image binary generation, SHA-256 checksums, corrupt-byte injection, and MinIO multipart/chunked storage.
