# The climbOS cloud device (docs/cloud-engine.md): the Mac app's Rust engine
# running headless (`climbos-engine`, feature `engine`: no Tauri, no window, no
# local AI, no Directory) as a standby team member on one small Fly.io machine.
# It syncs through the relay and sends scheduled work (outreach, replies and
# unsubscribes, journeys, posts, ad changes) only while it holds the sending
# lease, which the relay gives it only while no Mac holds it.
#
# Built from the repo root (fly deploy does this; Docker isn't needed locally):
#   docker build -f apps/relay/Dockerfile -t climbos-engine .
#
# PostgreSQL 19 runs inside the image on the Fly volume (/data), supervised by
# the engine exactly as on the Mac (src/postgres.rs, Unix socket, no network
# port): one machine, one volume, the same code path the Macs run.

# ---------------------------------------------------------------- build
FROM rust:1-trixie AS build
WORKDIR /repo
# Only what the engine's crate reads: its sources, the version, the shared
# packages and worker files its sources include, and the migrations.
COPY apps/mac/VERSION apps/mac/VERSION
COPY apps/mac/src-tauri apps/mac/src-tauri
COPY apps/worker/src apps/worker/src
COPY packages packages
COPY supabase/migrations supabase/migrations
RUN rm -rf apps/mac/src-tauri/target \
 && cd apps/mac/src-tauri \
 && cargo build --release --locked --no-default-features --features engine --bin climbos-engine \
 && install -D target/release/climbos-engine /out/climbos-engine

# ---------------------------------------------------------------- run
# The official PostgreSQL 19 image (Debian 13, as the builder, so glibc matches): initdb/postgres in /usr/lib/postgresql/19/bin,
# contrib (pg_trgm) included, and gosu to drop root after fixing the volume's owner.
FROM postgres:19-trixie
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tzdata \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --create-home --uid 10001 climbos
COPY --from=build /out/climbos-engine /usr/local/bin/climbos-engine
COPY supabase/migrations /app/migrations
COPY apps/relay/engine-entrypoint.sh /usr/local/bin/engine-entrypoint.sh
RUN chmod 0755 /usr/local/bin/engine-entrypoint.sh
ENV CLIMBOS_DATA_DIR=/data \
    CLIMBOS_PG_BIN=/usr/lib/postgresql/19/bin \
    CLIMBOS_MIGRATIONS_DIR=/app/migrations \
    TZ=UTC
# CLIMBOS_TEAM_JSON (the cloud device's team bundle from Admin › Devices › Set
# up cloud sending) comes from a Fly secret. Never bake it into the image.
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/local/bin/engine-entrypoint.sh"]
