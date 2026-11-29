#!/bin/bash
# Nightly climbOS database backup: pg_dump (custom format), encrypted with age
# to a public key, uploaded to S3-compatible storage (Tigris), old backups
# pruned (retention.sh), then a heartbeat to Uptime Kuma. Runs in the image
# built from infra/backup/Dockerfile; see infra/backup/README.md.
#
# Required environment:
#   DATABASE_URL            Postgres URL (session pooler or direct, not the 6543 transaction pooler)
#   BACKUP_AGE_RECIPIENT    age public key(s), "age1...", space-separated for several.
#                           The private key never goes on this machine.
#   BACKUP_BUCKET           bucket name, e.g. climbos-backups
#   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_ENDPOINT_URL_S3 (https://fly.storage.tigris.dev)
# Optional:
#   BACKUP_PREFIX           key prefix, default "db/" (one prefix per database)
#   BACKUP_HEARTBEAT_URL    Uptime Kuma push URL, called only after a good upload
#   BACKUP_KEEP_DAILY / _WEEKLY / _MONTHLY   default 14 / 8 / 12
#   BACKUP_PRUNE            "false" to skip deleting old backups
#   BACKUP_WORK_DIR         scratch space for the dump, default /tmp
#   AWS_REGION              default "auto" (Tigris)
#
# Exit codes: 0 done, 1 backup failed (no heartbeat sent), 2 bad configuration.

set -euo pipefail
umask 077

here=$(cd "$(dirname "$0")" && pwd)
log() { printf '%s backup: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
fail() { log "FAILED: $*"; exit 1; }

missing=()
for v in DATABASE_URL BACKUP_AGE_RECIPIENT BACKUP_BUCKET AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_ENDPOINT_URL_S3; do
  [ -n "${!v:-}" ] || missing+=("$v")
done
if [ ${#missing[@]} -gt 0 ]; then
  log "missing environment: ${missing[*]}"
  exit 2
fi

prefix=${BACKUP_PREFIX-db/}
case $prefix in
  '' | */) ;;
  *) prefix="$prefix/" ;;
esac
export AWS_REGION=${AWS_REGION:-auto}

recipients=()
for r in $BACKUP_AGE_RECIPIENT; do
  case $r in
    age1*) recipients+=(-r "$r") ;;
    *) log "BACKUP_AGE_RECIPIENT must hold age public keys (age1...), not a private key"; exit 2 ;;
  esac
done

work=$(mktemp -d "${BACKUP_WORK_DIR:-/tmp}/climbos-backup.XXXXXX")
trap 'rm -rf "$work"' EXIT

stamp=$(date -u +%Y-%m-%dT%H%M%SZ)
name="climbos-$stamp.dump.age"
key="$prefix$name"
dump="$work/db.dump"
enc="$work/$name"

log "dumping database"
# Custom format: compressed, and pg_restore can restore all of it or single
# schemas or tables. No owners or ACL changes are needed to read it back.
pg_dump --format=custom --compress=6 --no-owner --file="$dump" --dbname="$DATABASE_URL" \
  || fail "pg_dump exited with an error"

# A truncated or corrupt archive fails here, before anything is uploaded.
pg_restore --list "$dump" > "$work/toc.txt" || fail "the dump can't be read back (pg_restore --list)"
tables=$(grep -c ' TABLE DATA ' "$work/toc.txt" || true)
[ "${tables:-0}" -gt 0 ] || fail "the dump has no table data"

log "encrypting ($(wc -c < "$dump" | tr -d ' ') bytes, $tables tables)"
age "${recipients[@]}" -o "$enc" "$dump" || fail "age could not encrypt the dump"
rm -f "$dump"

size=$(wc -c < "$enc" | tr -d ' ')
sha=$(sha256sum "$enc" | cut -d ' ' -f 1)

log "uploading s3://$BACKUP_BUCKET/$key"
aws s3 cp "$enc" "s3://$BACKUP_BUCKET/$key" --only-show-errors --metadata "sha256=$sha" \
  || fail "upload failed"

remote_size=$(aws s3api head-object --bucket "$BACKUP_BUCKET" --key "$key" --query ContentLength --output text) \
  || fail "the uploaded backup can't be found"
[ "$remote_size" = "$size" ] || fail "uploaded size $remote_size doesn't match local size $size"
log "uploaded $size bytes, sha256 $sha"

if [ "${BACKUP_PRUNE:-true}" != "false" ]; then
  # Listing errors stop the prune, never the backup (it's already safe).
  if listing=$(aws s3api list-objects-v2 --bucket "$BACKUP_BUCKET" --prefix "$prefix" --query 'Contents[].Key' --output text); then
    doomed=$(printf '%s\n' "$listing" | tr '\t' '\n' | grep -v '^None$' | grep -v '^$' \
      | "$here/retention.sh" "${BACKUP_KEEP_DAILY:-14}" "${BACKUP_KEEP_WEEKLY:-8}" "${BACKUP_KEEP_MONTHLY:-12}" || true)
    count=0
    while IFS= read -r old; do
      [ -n "$old" ] || continue
      # Never the backup just made, whatever retention.sh says.
      [ "$old" != "$key" ] || continue
      if aws s3 rm "s3://$BACKUP_BUCKET/$old" --only-show-errors; then
        count=$((count + 1))
      else
        log "warning: could not delete $old"
      fi
    done <<< "$doomed"
    log "pruned $count old backups"
  else
    log "warning: could not list old backups; nothing pruned"
  fi
fi

if [ -n "${BACKUP_HEARTBEAT_URL:-}" ]; then
  # Uptime Kuma push monitor: it alerts when a day passes without this call.
  if curl -fsS -o /dev/null -m 15 --retry 3 --retry-delay 5 "$BACKUP_HEARTBEAT_URL"; then
    log "heartbeat sent"
  else
    log "warning: heartbeat failed (the backup itself is uploaded)"
  fi
fi

log "done: $key"
