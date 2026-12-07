# syntax=docker/dockerfile:1
# Imagen única del monorepo con tres destinos:
#   backend  API HTTP del dashboard (y servidor MCP por stdio con otro comando)
#   web      dashboard estático servido por nginx, que reenvía /api al backend

FROM node:24-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig*.json ./
COPY packages/core/package.json packages/core/
COPY packages/adapters/package.json packages/adapters/
COPY packages/mcp-server/package.json packages/mcp-server/
COPY packages/api/package.json packages/api/
COPY apps/dashboard/package.json apps/dashboard/
RUN pnpm install --frozen-lockfile
COPY packages packages
COPY apps apps
COPY scripts scripts
RUN pnpm build && pnpm --filter @social-pilot/dashboard build

# Solo dependencias de producción para el backend.
FROM node:24-alpine AS prod-deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/adapters/package.json packages/adapters/
COPY packages/mcp-server/package.json packages/mcp-server/
COPY packages/api/package.json packages/api/
COPY apps/dashboard/package.json apps/dashboard/
RUN pnpm install --frozen-lockfile --prod --filter "./packages/**"

FROM node:24-alpine AS backend
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    SOCIAL_PILOT_STORAGE_DIR=/data
WORKDIR /app
COPY --from=prod-deps /app ./
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/packages/adapters/dist packages/adapters/dist
COPY --from=build /app/packages/mcp-server/dist packages/mcp-server/dist
COPY --from=build /app/packages/api/dist packages/api/dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8787/api/health || exit 1
CMD ["node", "packages/api/dist/main.js"]

FROM nginx:1.29-alpine AS web
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/dashboard/dist /usr/share/nginx/html
EXPOSE 80
