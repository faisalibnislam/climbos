# The climbOS cloud device (docs/Plan.md 10.8a): the Mac app's engine running
# headless on Cloudflare Containers as a standby team member. It syncs through
# the relay and sends scheduled work only while it holds the sending lease
# (when the team's chosen Mac is away). Built from the repo root:
#   docker build -f apps/relay/Dockerfile -t climbos-cloud-device .
FROM node:24-bookworm-slim AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter @climbos/mac... \
 && cd apps/mac && node scripts/build-engine.mjs \
 && mkdir -p /out && cp -R dist-engine /out/dist-engine && cp -R ../../supabase/migrations /out/migrations

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /out/ /app/
# The engine finds migrations beside dist-engine; its data lives on the container's disk and is rebuilt from the relay on a fresh start.
ENV CLIMBOS_STANDBY=1 CLIMBOS_HEADLESS=1 CLIMBOS_LAN=off CLIMBOS_DATA_DIR=/data NODE_ENV=production
# CLIMBOS_TEAM_JSON (the cloud device's team bundle from Admin > Devices) comes from a Worker secret.
EXPOSE 8080
CMD ["node", "--max-old-space-size=768", "/app/dist-engine/main.mjs"]
