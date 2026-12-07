#!/bin/sh
# Fly mounts the volume owned by root; PostgreSQL refuses to run as root, so the
# volume is handed to the `climbos` user and the engine runs as that user.
set -eu
DATA="${CLIMBOS_DATA_DIR:-/data}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA"
  chown climbos:climbos "$DATA"
  chmod 0700 "$DATA"
  exec gosu climbos /usr/local/bin/climbos-engine "$@"
fi
exec /usr/local/bin/climbos-engine "$@"
