# ParikshaHub — Operations & Scaling Runbook

## 1. Deployment Architecture

- **Stateless API Services**: 6 Express/Node.js services (`:3001`–`:3006`) behind an API gateway / reverse proxy (`nginx` in Docker Compose).
- **Horizontally Scalable Workers**: `admit-card-worker` and `scoring-worker` consume RabbitMQ queues with `prefetch` back-pressure. Scale with:

  ```bash
  docker compose up --scale scoring-worker=3 --scale admit-card-worker=3
  ```

- **Data Stores**: PostgreSQL 16 (6 isolated DBs), Redis 7 (result read-model cache), RabbitMQ 3.13 (durable events + retry + DLQ), MinIO (private buckets for admit cards and answer sheets).

## 2. Result-Day Operations (20 Lakh Lookups / Hour)

- **Throughput Target**: 2,000,000 lookups / 3,600s ≈ **556 req/s average** (plan for ~2,500 req/s peak).
- **Read-Model Decoupling**: `results-service` warms Redis (`result:cand:{candidateId}`) on atomic publication activation. `assessment-service` and `scoring-worker` can be completely stopped without affecting result lookups.
- **k6 Load Test**: Run `k6 run scripts/load-tests/result-lookup.js` against a live `results-service`.

## 3. Notification Capacity Analysis

- **Constraint**: 900,000 SMS at 100 msg/s = 9,000s (150 minutes) theoretical minimum, exceeding a 30-minute window.
- **Mitigation**: `integration-service` uses WhatsApp (higher throughput) for opted-in candidates and as automatic fallback whenever SMS experiences silent loss (`2%`) or rate-limit/provider failures.

## 4. Failure Recovery & Financial/Scoring Integrity

- **Worker Crashes**: RabbitMQ unacked messages are redelivered automatically; `processed_events` + `candidate_scores(scoring_run_id, candidate_id)` prevent duplicate work.
- **Financial Integrity**: Partial unique index `uq_payments_exam_fee_success` + `refunds(objection_id)` unique constraint + append-only `financial_ledger`.
- **Estimated Monthly Cloud Cost (Baseline AWS/Managed)**: ~$450–$650/month off-peak (RDS db.m6i.large + ElastiCache + AmazonMQ/EC2 + S3), scaling to ~$1,500/month during exam/result-day spikes.
