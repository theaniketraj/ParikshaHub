# ParikshaHub

Distributed examination and recruitment management platform built with TypeScript, Express, Prisma, PostgreSQL, Redis, RabbitMQ, MinIO, and React + Vite.

## Architecture at a Glance

- **6 Bounded-Context Services**: `application-service` (:3001), `payment-service` (:3002), `exam-operations-service` (:3003), `assessment-service` (:3004), `results-service` (:3005), `integration-service` (:3006).
- **2 Scalable Workers**: `admit-card-worker`, `scoring-worker`.
- **5 Fault-Injectable Simulators**: `payment-gateway` (:4001), `sms-vendor` (:4002), `whatsapp-vendor` (:4003), `scanning-hub` (:4004), `department-endpoint` (:4005).
- **Web Portal (`apps/web`)**: Role-based operational & candidate UI (:3000 in Docker, :5173 in Vite dev).

## One-Command Startup

```bash
docker compose up --build
```

Scale workers horizontally:

```bash
docker compose up --scale scoring-worker=3 --scale admit-card-worker=2
```

## Demo Accounts (Password: `DemoPassword!2026`)

| Role                  | Email                          |
| --------------------- | ------------------------------ |
| Candidate             | `candidate@parikshahub.local`  |
| Board Admin           | `admin@parikshahub.local`      |
| Controller of Exams   | `controller@parikshahub.local` |
| Finance               | `finance@parikshahub.local`    |
| Subject Expert        | `expert@parikshahub.local`     |
| Scanning Hub Operator | `scanhub@parikshahub.local`    |
| IT Operator           | `itops@parikshahub.local`      |
| Recruiting Department | `department@parikshahub.local` |
| Candidate Helpdesk    | `helpdesk@parikshahub.local`   |

## Testing & Scenario Runner

```bash
# Build all workspace packages
pnpm build

# Run unit, fast-check property, and 9-lakh allocation stress tests
pnpm test

# Run individual or all live end-to-end scenarios
pnpm scenario run 1 --seed 42
pnpm scenario run all --seed 42

# Run k6 result lookup load test
k6 run scripts/load-tests/result-lookup.js
```

## Documentation Index

- [Initial Assessment](docs/initial-assessment.md)
- [Solution Specification](docs/solution.md)
- [System Architecture](docs/architecture.md)
- [Event Catalogue](docs/events.md)
- [OpenAPI Specification](docs/openapi.yaml)
- [Operations Runbook](docs/operations.md)
- [Design System](docs/design-system.md)
- [Scenario Matrix](docs/scenario-matrix.md)
- [Architecture Decision Records](docs/adr/)
