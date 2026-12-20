# ADR-0001: RabbitMQ for Asynchronous Event & Job Infrastructure

## Status

Accepted

## Context

ParikshaHub requires durable asynchronous messaging across 6 services and 5+ worker types, including retry with exponential backoff, dead-letter queues, priority handling for admit-card reissues, back-pressure (`prefetch`), and independent worker scaling (`docker compose up --scale scoring-worker=3`).

## Options Considered

1. **RabbitMQ**: Mature AMQP broker with native durable exchanges/queues, `x-max-priority` queues, TTL-based retry exchanges, DLQs, and simple Node.js client (`amqplib`).
2. **Apache Kafka**: High-throughput log, but lacks native per-message priority queues, requires ZooKeeper/KRaft operational weight in Docker Compose, and is overkill for task-queue semantics.
3. **Redis Streams / BullMQ**: Lightweight, but mixing cache and durable business-event broker in one Redis instance weakens durability guarantees under memory pressure.

## Decision

Use **RabbitMQ** for all domain events and background worker queues, while reserving Redis strictly for ephemeral caching and rate limiting.

## Consequences

- Native support for durable topic exchanges, priority queues, dead-lettering, and consumer prefetch back-pressure.
- Requires explicit transactional outbox + idempotent inbox in PostgreSQL because RabbitMQ provides at-least-once delivery.
