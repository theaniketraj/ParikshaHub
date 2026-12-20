# ADR-0002: Service Boundaries & Database Ownership

## Status

Accepted

## Context

The specification prescribes 6 logical domains: Application, Payment, Exam Operations, Assessment, Results, and Integration/Notification. Each service must own its data without cross-service database queries.

## Options Considered

1. **6 independent Node.js/Express services + 6 isolated PostgreSQL databases** (hosted in one PostgreSQL container for local dev).
2. **Modular monolith** with one database and logical schemas.
3. **6 separate PostgreSQL containers**.

## Decision

Implement **6 independently runnable services**, each connecting exclusively to its own PostgreSQL database (`application_db`, `payment_db`, `exam_ops_db`, `assessment_db`, `results_db`, `integration_db`) inside a single PostgreSQL 16 container.

## Consequences

- Enforces true data ownership: a service physically cannot join another service's tables.
- Keeps local Docker Compose memory footprint reasonable on a developer workstation compared to 6 separate Postgres containers.
- Cross-service state synchronization happens strictly via RabbitMQ events or documented REST APIs.
