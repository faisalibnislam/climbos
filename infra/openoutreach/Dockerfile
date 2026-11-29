# climbOS managed sending: the platform's one OpenOutreach bridge (sending half only),
# shared by every workspace that doesn't use its own Gmail or Outlook.
# Build from this folder:  fly deploy --config fly.toml   (or docker build .)
#
# Pins (all at least two weeks old on 2026-11-29):
# - OpenOutreach commit a85a992f4ebfd7d27fd28edb638b97b2c2d433e1 (2026-11-14,
#   Apache-2.0) pins its sending half exactly: openoutsend==0.1.77 (PyPI,
#   2026-11-14, Apache-2.0). climbOS installs that sending half only; the finder
#   (openoutfind==0.1.78) isn't used yet, so it isn't in the image.
# - python:3.12.15-slim-bookworm (2026-10-21), by digest.
#
# Upgrading: pick a newer OpenOutreach commit, read the openoutsend version its
# pyproject.toml pins, change OPENOUTSEND_VERSION, rebuild, and run the bridge
# tests (bridge/test_server.py) plus one real pass on a test mailbox.

FROM python:3.12.15-slim-bookworm@sha256:6a0e06f5ba0b373d051aabd3fffb9b873f27f9a2a3a14bcbe37dee6f0e3bbc70

ARG OPENOUTREACH_COMMIT=a85a992f4ebfd7d27fd28edb638b97b2c2d433e1
ARG OPENOUTSEND_VERSION=0.1.77

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    OPENOUTREACH_COMMIT=${OPENOUTREACH_COMMIT} \
    BRIDGE_VERSION=2 \
    OUTSEND_HOME=/data/openoutsend \
    PORT=8080 \
    PATH=/opt/venv/bin:$PATH

RUN python -m venv /opt/venv \
 && /opt/venv/bin/pip install "openoutsend==${OPENOUTSEND_VERSION}" \
 && useradd --create-home --uid 1000 app

LABEL org.opencontainers.image.title="climbOS OpenOutreach bridge" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later AND Apache-2.0" \
      org.climbos.openoutreach.commit="${OPENOUTREACH_COMMIT}" \
      org.climbos.openoutsend.version="${OPENOUTSEND_VERSION}"

WORKDIR /app
COPY bridge/engine.py bridge/server.py /app/bridge/
COPY start.sh /app/start.sh
RUN chmod 0755 /app/start.sh

EXPOSE 8080
# Starts as root only to give the mounted volume to the app user, then drops to it.
CMD ["/app/start.sh"]
