# climbOS worker image. Build from the repository root:
#   docker build -f apps/worker/Dockerfile -t climbos-worker .
# Stage 1 installs only the worker and its workspace packages, then
# `pnpm deploy` copies them with production dependencies into /out.
# Stage 2 runs that as a non-root user. TypeScript runs through tsx, since
# the workspace packages ship their TypeScript sources.

FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter @climbos/worker... \
 && pnpm --filter @climbos/worker deploy --legacy --prod /out \
 && rm -f /out/src/*.test.ts

FROM node:22-bookworm-slim AS run
ENV NODE_ENV=production PORT=8080
# tini forwards SIGTERM to node so the worker can finish its jobs on shutdown.
RUN apt-get update && apt-get install -y --no-install-recommends tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build --chown=node:node /out /app
# WORKDIR makes /app root-owned; DuckDB's extension folder must be writable by node.
RUN mkdir -p /app/.duckdb/extensions && chown -R node:node /app/.duckdb
USER node
# DuckDB (Overture Maps Places lead search) ships its native library for linux
# x64 glibc in @duckdb/node-bindings-linux-x64. Install its httpfs extension
# now, built for this exact DuckDB, so the worker never downloads code at run time.
ENV DUCKDB_EXTENSION_DIRECTORY=/app/.duckdb/extensions
RUN node -e "import('@duckdb/node-api').then(async ({ DuckDBInstance }) => { \
      const db = await DuckDBInstance.create(':memory:', { extension_directory: process.env.DUCKDB_EXTENSION_DIRECTORY }); \
      const c = await db.connect(); await c.run('INSTALL httpfs; LOAD httpfs'); console.log('duckdb httpfs installed'); })"
EXPOSE 8080
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--import", "tsx", "src/main.ts"]
