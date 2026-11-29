#!/bin/sh
# Fly mounts the volume owned by root; hand it to the app user, then drop root.
set -eu
mkdir -p "${OUTSEND_HOME:-/data/openoutsend}"
chown -R app:app /data
chmod 0700 /data
cd /app/bridge
export HOME=/home/app
exec setpriv --reuid=app --regid=app --init-groups --inh-caps=-all python server.py
