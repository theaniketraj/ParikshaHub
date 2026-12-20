FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@10.6.5

WORKDIR /app

COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY services ./services
COPY workers ./workers
COPY simulators ./simulators
COPY scripts ./scripts

RUN pnpm install --no-frozen-lockfile

RUN pnpm --filter @parikshahub/application-service prisma:generate \
 && pnpm --filter @parikshahub/payment-service prisma:generate \
 && pnpm --filter @parikshahub/exam-operations-service prisma:generate \
 && pnpm --filter @parikshahub/assessment-service prisma:generate \
 && pnpm --filter @parikshahub/results-service prisma:generate \
 && pnpm --filter @parikshahub/integration-service prisma:generate

RUN pnpm build
