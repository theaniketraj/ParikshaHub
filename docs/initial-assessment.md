# Initial Repository & Environment Assessment

## 1. Repository State

Inspected `d:\ParikshaHub` on 2026-12-19.

The repository is currently a greenfield workspace containing only two specification documents:

- `d:\ParikshaHub\handoff.md` (1,243 lines): Engineering handoff specification detailing product context, mandatory technology stack, service boundaries, event-driven infrastructure, critical business logic, simulators, scenario runner, testing strategy, Docker setup, milestones, and non-negotiable engineering rules.
- `d:\ParikshaHub\code.md` (1,002 lines): Code quality, engineering discipline, UI/UX design direction, component system, accessibility, performance, and quality gate standards.

### What Exists

- Specification and design directives (`handoff.md`, `code.md`).
- No application source code, `package.json`, `pnpm-workspace.yaml`, `docker-compose.yml`, database schemas, migrations, tests, or CI configuration exist yet.
- No git repository has been initialized yet (`d:\ParikshaHub\.git` is absent).

### What Is Missing

Everything required for a runnable platform must be created from scratch:

- Monorepo workspace configuration (`pnpm-workspace.yaml`, root `package.json`, TypeScript base config, ESLint/Prettier config).
- Shared packages (`event-contracts`, `shared-types`, `logging`, `configuration`, `testing`).
- Independently runnable backend services (`application-service`, `payment-service`, `exam-operations-service`, `assessment-service`, `results-service`, `integration-service`).
- Background workers (`allocation-worker`, `admit-card-worker`, `scan-ingestion-worker`, `scoring-worker`, `notification-worker`, `outbox-publisher`).
- External system simulators (`payment-gateway`, `sms-vendor`, `whatsapp-vendor`, `scanning-hub`, `department-endpoint`).
- Frontend application (`apps/web` — React + Vite + TypeScript).
- Infrastructure (`docker-compose.yml`, PostgreSQL multi-DB init script, Redis, RabbitMQ, MinIO).
- Scenario runner (`scripts/scenarios`), seed scripts (`scripts/seed`), and k6 load tests (`scripts/load-tests`).
- Documentation (`docs/solution.md`, `docs/architecture.md`, `docs/events.md`, `docs/openapi.yaml`, `docs/operations.md`, `docs/design-system.md`, `docs/scenario-matrix.md`, `docs/adr/*`).

---

## 2. Development Environment Inspection

| Tool / Runtime   | Status      | Observed Version / Notes                                                                                                                                                                 |
| ---------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operating System | Windows     | Local workspace `d:\ParikshaHub`                                                                                                                                                         |
| Node.js          | Available   | `v26.15.1`                                                                                                                                                                               |
| npm              | Available   | `11.21.3`                                                                                                                                                                                |
| pnpm             | Not on PATH | `pnpm` not recognized; `corepack` not present. Can be installed via `npm install -g pnpm` or invoked via `npx pnpm` when setting up the monorepo.                                        |
| Docker CLI       | Available   | `Docker version 29.10.2, build 57d3ebd`                                                                                                                                                  |
| Docker Compose   | Available   | `Docker Compose version v5.8.1`                                                                                                                                                          |
| Docker Daemon    | Not running | `docker info` failed to connect to `//./pipe/dockerDesktopLinuxEngine`. Docker Desktop must be started before running `docker compose up --build` or container-backed integration tests. |
| Git              | Available   | `git version 2.56.1.windows.2`                                                                                                                                                           |

---

## 3. Early Architectural Risks & Observations

1. **Docker Daemon Dependency**: All infrastructure (PostgreSQL, Redis, RabbitMQ, MinIO) and one-command startup (`docker compose up --build`) require Docker Desktop to be running. We should verify Docker Desktop startup in Milestone 1 before proceeding to database migrations and queue integration.
2. **Scale vs. Local Runtime**: Full-scale targets (9 lakh / 900,000 candidates, 20 lakh / 2,000,000 result lookups in 1 hour, 900,000 SMS at 100 msg/s) must be supported algorithmically and tested via dedicated stress/load scripts, while local Docker Compose dev/scenario runs must support a configurable scale factor so developers and reviewers can run end-to-end scenarios quickly without exhausting laptop RAM.
3. **Strict Service Database Isolation**: Running 6 logical services in Docker Compose with separate PostgreSQL databases inside a single PostgreSQL instance (`parikshahub_application`, `parikshahub_payment`, `parikshahub_exam_ops`, `parikshahub_assessment`, `parikshahub_results`, `parikshahub_integration`) gives strict schema/database isolation without exploding container count. Each service will receive only its own `DATABASE_URL`.
4. **Shared Outbox Publisher vs. Per-Service Outbox**: Each service owns an `outbox_events` table in its own database. Either each service runs an in-process outbox poller or a dedicated outbox-publisher worker connects to configured service outboxes. Running a lightweight outbox poller loop per service (or a configurable `outbox-publisher` process) ensures zero cross-database leakage while keeping container count manageable. This is documented in ADR-0003.
5. **SMS Capacity Constraint**: As noted in `handoff.md`, 900,000 SMS at 100 msg/s takes 9,000s (150 minutes) in the best case—exceeding a 30-minute notification window. Multi-channel dispatch (WhatsApp primary/parallel + SMS fallback/parallel) and explicit capacity documentation are mandatory.
