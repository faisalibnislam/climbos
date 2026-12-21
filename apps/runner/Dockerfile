# Build from the repository root: docker build -f apps/runner/Dockerfile .
# Keep this tag and the "playwright" version in package.json the same. Update both before each deploy, for WebKit's security fixes.
FROM mcr.microsoft.com/playwright:v1.66.1-noble
RUN apt-get update && apt-get install -y --no-install-recommends iptables && rm -rf /var/lib/apt/lists/* && npm install -g pnpm@10.34.5
WORKDIR /app
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages/engine packages/engine
COPY packages/email packages/email
COPY packages/errors packages/errors
COPY packages/scenes packages/scenes
COPY apps/cloud apps/cloud
COPY apps/runner apps/runner
ENV NODE_ENV=production PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN pnpm install --frozen-lockfile --prod --filter @climbos/runner...
WORKDIR /app/apps/runner
EXPOSE 8080
CMD ["./start.sh"]
