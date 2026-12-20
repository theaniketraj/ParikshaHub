FROM node:22-bookworm-slim AS build
RUN npm install -g pnpm@10.6.5
WORKDIR /app
COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web ./apps/web
RUN pnpm install --no-frozen-lockfile --filter @parikshahub/web...
RUN pnpm --filter @parikshahub/web build

FROM nginx:alpine
COPY infra/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
