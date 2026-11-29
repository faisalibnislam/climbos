#!/bin/bash
# Restores a climbOS backup made by backup.sh. Run it on your own computer
# (the age private key never goes on a server), for the quarterly drill or a
# real recovery. See "Restore drill" in infra/backup/README.md.
#
#   restore.sh <backup>         <backup> is a local .dump.age file, an object key
#                               (db/climbos-2026-11-29T031700Z.dump.age) or "latest"
#
# Environment:
#   AGE_IDENTITY_FILE       age private key file (from the password manager; delete it afterwards)
#   RESTORE_DATABASE_URL    the database to restore INTO (a scratch project for the drill)
#   RESTORE_CONFIRM_HOST    must equal the host in RESTORE_DATABASE_URL, so a typo
#                           can't restore over the wrong database
#   RESTORE_MODE            "supabase" (default): auth.users and auth.identities rows,
#                           then the public and graphile_worker schemas, into a fresh
#                           Supabase project with no migrations applied.
#                           "full": every schema, without owners or grants (plain Postgres).
#                           "download": decrypt and check only; prints the dump's path.
#   To download by key or "latest": BACKUP_BUCKET, BACKUP_PREFIX (default db/),
#   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_ENDPOINT_URL_S3, AWS_REGION (default auto).
#   RESTORE_WORK_DIR        where to keep the decrypted dump, default a new temp folder
#                           (deleted at the end unless RESTORE_MODE=download)

set -euo pipefail
umask 077

log() { printf 'restore: %s\n' "$*" >&2; }
fail() { log "FAILED: $*"; exit 1; }

[ $# -eq 1 ] || { sed -n '2,24p' "$0" >&2; exit 2; }
src=$1
mode=${RESTORE_MODE:-supabase}
case $mode in supabase | full | download) ;; *) fail "RESTORE_MODE must be supabase, full or download" ;; esac
[ -n "${AGE_IDENTITY_FILE:-}" ] && [ -r "$AGE_IDENTITY_FILE" ] || fail "set AGE_IDENTITY_FILE to the age private key file"

if [ "$mode" != download ]; then
  [ -n "${RESTORE_DATABASE_URL:-}" ] || fail "set RESTORE_DATABASE_URL"
  # postgres://user:pass@host:port/db?x -> host
  host=$(printf '%s' "$RESTORE_DATABASE_URL" | sed -E 's#^[a-z]+://##; s#^[^@/]*@##; s#[:/?].*$##')
  [ -n "$host" ] || fail "can't read the host from RESTORE_DATABASE_URL"
  [ "${RESTORE_CONFIRM_HOST:-}" = "$host" ] || fail "set RESTORE_CONFIRM_HOST=$host to confirm the restore target"
fi

work=${RESTORE_WORK_DIR:-}
if [ -z "$work" ]; then
  work=$(mktemp -d "${TMPDIR:-/tmp}/climbos-restore.XXXXXX")
  [ "$mode" = download ] || trap 'rm -rf "$work"' EXIT
fi
mkdir -p "$work"

prefix=${BACKUP_PREFIX-db/}
case $prefix in '' | */) ;; *) prefix="$prefix/" ;; esac
export AWS_REGION=${AWS_REGION:-auto}

if [ -f "$src" ]; then
  enc=$src
else
  [ -n "${BACKUP_BUCKET:-}" ] || fail "$src is not a file; set BACKUP_BUCKET (and the AWS_* variables) to download it"
  key=$src
  if [ "$src" = latest ]; then
    key=$(aws s3api list-objects-v2 --bucket "$BACKUP_BUCKET" --prefix "${prefix}climbos-" --query 'Contents[].Key' --output text \
      | tr '\t' '\n' | grep -E '\.dump\.age$' | sort | tail -n 1)
    [ -n "$key" ] || fail "no backups under s3://$BACKUP_BUCKET/$prefix"
  fi
  enc="$work/$(basename "$key")"
  log "downloading s3://$BACKUP_BUCKET/$key"
  aws s3 cp "s3://$BACKUP_BUCKET/$key" "$enc" --only-show-errors || fail "download failed"
  want=$(aws s3api head-object --bucket "$BACKUP_BUCKET" --key "$key" --query 'Metadata.sha256' --output text || true)
  if [ -n "$want" ] && [ "$want" != None ]; then
    got=$( (sha256sum "$enc" 2>/dev/null || shasum -a 256 "$enc") | cut -d ' ' -f 1)
    [ "$got" = "$want" ] || fail "checksum mismatch: the download is damaged"
    log "checksum ok"
  fi
fi

dump="$work/db.dump"
age --decrypt -i "$AGE_IDENTITY_FILE" -o "$dump" "$enc" || fail "age could not decrypt (wrong key?)"
pg_restore --list "$dump" > "$work/toc.txt" || fail "the archive is damaged"
log "archive ok: $(grep -c ' TABLE DATA ' "$work/toc.txt" || true) tables"

if [ "$mode" = download ]; then
  log "decrypted dump: $dump (delete it when done)"
  printf '%s\n' "$dump"
  exit 0
fi

log "restoring into $host ($mode)"
if [ "$mode" = supabase ]; then
  # Accounts first: public tables point at auth.users.
  pg_restore --data-only --no-owner --exit-on-error --dbname="$RESTORE_DATABASE_URL" \
    -n auth -t users -t identities "$dump" || fail "restoring auth.users / auth.identities failed"
  # Then the app. "schema public already exists" is expected on Supabase and
  # ignored; anything else makes the error count non-zero.
  set +e
  pg_restore --no-owner --dbname="$RESTORE_DATABASE_URL" -n public -n graphile_worker "$dump" 2> "$work/restore.log"
  status=$?
  set -e
  others=$(grep -E '^pg_restore: error' "$work/restore.log" | grep -cv 'schema "public" already exists' || true)
  if [ "$status" -ne 0 ] && [ "${others:-0}" -gt 0 ]; then
    cat "$work/restore.log" >&2
    fail "pg_restore reported $others errors"
  fi
else
  pg_restore --no-owner --no-acl --exit-on-error --dbname="$RESTORE_DATABASE_URL" "$dump" || fail "pg_restore failed"
fi

log "row counts after restore:"
psql "$RESTORE_DATABASE_URL" -X -v ON_ERROR_STOP=1 -A -F ' ' -t <<'SQL' >&2
select 'auth.users', count(*) from auth.users
union all select 'workspaces', count(*) from public.workspaces
union all select 'workspace_members', count(*) from public.workspace_members
union all select 'companies', count(*) from public.companies
union all select 'contacts', count(*) from public.contacts
union all select 'credit_ledger', count(*) from public.credit_ledger
union all select 'audit_log', count(*) from public.audit_log;
SQL
log "done"
