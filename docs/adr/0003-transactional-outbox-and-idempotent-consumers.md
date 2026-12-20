# ADR-0003: Transactional Outbox & Idempotent Consumers

## Status

Accepted

## Context

Services must never commit a database state change and lose the corresponding domain event, nor repeat irreversible side effects when RabbitMQ redelivers a message.

## Decision

1. **Transactional Outbox**: Every service database includes an `outbox_events` table (`id`, `event_id`, `event_type`, `event_version`, `routing_key`, `aggregate_id`, `correlation_id`, `causation_id`, `payload`, `status`, `attempts`, `next_attempt_at`, `created_at`, `published_at`). Domain mutations and outbox inserts execute in the same PostgreSQL transaction. An outbox publisher polls `PENDING` rows using `SELECT ... FOR UPDATE SKIP LOCKED` and publishes to RabbitMQ with publisher confirms.
2. **Idempotent Consumers**: Every consumer database includes a `processed_events` table with `PRIMARY KEY (event_id, consumer_name)`. The consumer checks/inserts into `processed_events` inside the same database transaction as its business state update.

## Consequences

- Eliminates dual-write inconsistency between PostgreSQL and RabbitMQ.
- Safely handles duplicate deliveries, worker crashes mid-processing, and out-of-order retries.
