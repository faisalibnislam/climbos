# climbOS database backup image: pg_dump/pg_restore 17 (Supabase runs
# Postgres 17; a newer client can dump an older server, never the reverse),
# age for encryption, the AWS CLI for Tigris (S3-compatible), curl for the
# heartbeat. Build from the repository root:
#   docker build -f infra/backup/Dockerfile -t climbos-backup infra/backup
# or with Fly: fly deploy infra/backup --config infra/backup/fly.toml --build-only --push
#
# postgres:17.11-alpine3.24, pushed 2026-11-11. Packages are pinned to the
# Alpine 3.24 versions; if one is replaced by a security update the build
# fails, and the pin should be moved to the new version.
FROM postgres:17.11-alpine3.24@sha256:e5d2edd28b1f8d40a0a6c0c9cdc545b19b56a0d5d88f94bc11a97d970d4700d0

RUN apk add --no-cache \
      age=1.3.2-r1 \
      aws-cli=2.34.63-r0 \
      bash=5.3.9-r1 \
      curl=8.23.0-r0

COPY --chmod=0755 backup.sh restore.sh retention.sh /usr/local/bin/

# Not the database server: no data directory, no root.
USER postgres
WORKDIR /tmp
ENTRYPOINT ["/usr/local/bin/backup.sh"]
