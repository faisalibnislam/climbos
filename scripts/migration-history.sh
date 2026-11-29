#!/bin/bash
# Records migrations that were applied by hand (SQL editor) in the linked
# Supabase project's migration history, so `supabase db push` only runs the
# rest, then checks the schema for drift. See docs/deploy.md, section 9.
#
#   scripts/migration-history.sh [options] (--through <version> | --all | <version>...)
#
#   --through V    every local migration up to and including version V
#   --all          every local migration
#   <version>...   exactly these versions
#   --apply        really run `supabase migration repair` (default: dry run, prints the command;
#                  the read-only list, push --dry-run and drift checks still run)
#   --force        repair even if the object check below finds missing objects
#   --skip-diff    skip the drift check (`supabase db diff` needs Docker)
#
# Environment:
#   CONFIRM_PROJECT_REF   required with --apply; must equal the linked project's ref
#   CHECK_DATABASE_URL    optional Postgres URL of the same project. When set, each
#                         migration's tables and functions in the public schema are
#                         checked to exist before it is marked applied.
#
# It never runs a migration. Link first: supabase link --project-ref <ref>

set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
log() { printf 'migration-history: %s\n' "$*" >&2; }
fail() { log "$*"; exit 1; }

apply=false force=false diff=true through="" all=false
versions=()
while [ $# -gt 0 ]; do
  case $1 in
    --apply) apply=true ;;
    --force) force=true ;;
    --skip-diff) diff=false ;;
    --all) all=true ;;
    --through) through=${2:-}; shift ;;
    -h | --help) sed -n '2,23p' "$0"; exit 0 ;;
    [0-9]*) versions+=("$1") ;;
    *) fail "unknown option $1 (see --help)" ;;
  esac
  shift
done

command -v supabase > /dev/null || fail "the Supabase CLI isn't installed"
# The CLI keeps the linked ref in supabase/.temp (project-ref in older
# versions, linked-project.json in newer ones).
ref=""
if [ -s supabase/.temp/project-ref ]; then
  ref=$(tr -d '[:space:]' < supabase/.temp/project-ref)
elif [ -s supabase/.temp/linked-project.json ]; then
  ref=$(sed -nE 's/.*"ref"[[:space:]]*:[[:space:]]*"([a-z0-9]+)".*/\1/p' supabase/.temp/linked-project.json | head -n 1)
fi
[ -n "$ref" ] || fail "no linked project; run: supabase link --project-ref <ref>"
log "linked project: $ref"

local_versions=()
for f in supabase/migrations/*.sql; do
  b=$(basename "$f")
  local_versions+=("${b%%_*}")
done

if $all; then
  versions=("${local_versions[@]}")
elif [ -n "$through" ]; then
  [[ $through =~ ^[0-9]{14}$ ]] || fail "--through needs a 14-digit version"
  for v in "${local_versions[@]}"; do
    [[ $v > $through ]] || versions+=("$v")
  done
fi
[ ${#versions[@]} -gt 0 ] || fail "say which migrations are applied: --through <version>, --all or a list of versions"

for v in "${versions[@]}"; do
  [[ $v =~ ^[0-9]{14}$ ]] || fail "$v is not a migration version"
  printf '%s\n' "${local_versions[@]}" | grep -qx "$v" || fail "no local migration has version $v"
done
log "${#versions[@]} migrations to mark as applied: ${versions[*]}"

if [ -n "${CHECK_DATABASE_URL:-}" ]; then
  command -v psql > /dev/null || fail "CHECK_DATABASE_URL is set but psql isn't installed"
  missing=0
  for v in "${versions[@]}"; do
    f=$(ls supabase/migrations/"${v}"_*.sql)
    names=$( { grep -oiE 'create table (if not exists )?public\.[a-z0-9_]+' "$f" | sed -E 's/.*public\./table /';
               grep -oiE 'create (or replace )?function public\.[a-z0-9_]+' "$f" | sed -E 's/.*public\./function /'; } | sort -u || true)
    while read -r kind name; do
      [ -n "${name:-}" ] || continue
      if [ "$kind" = table ]; then
        sql="select to_regclass('public.$name') is not null"
      else
        sql="select exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = '$name')"
      fi
      if [ "$(psql "$CHECK_DATABASE_URL" -X -A -t -v ON_ERROR_STOP=1 -c "$sql")" != t ]; then
        log "  $v: $kind public.$name is missing"
        missing=$((missing + 1))
      fi
    done <<< "$names"
  done
  if [ "$missing" -gt 0 ]; then
    log "$missing objects are missing: those migrations may not be applied (or a later one removed the object)."
    $force || fail "not marking anything applied. Leave those versions out so db push runs them, or pass --force."
  else
    log "every table and function those migrations create exists"
  fi
else
  log "CHECK_DATABASE_URL not set: trusting the list without checking the database"
fi

log "remote history before:"
supabase migration list --linked

cmd=(supabase migration repair --linked --status applied "${versions[@]}")
if $apply; then
  [ "${CONFIRM_PROJECT_REF:-}" = "$ref" ] || fail "set CONFIRM_PROJECT_REF=$ref to confirm you mean this project"
  "${cmd[@]}"
  log "remote history after:"
  supabase migration list --linked
else
  log "dry run: nothing changed. To record the history, run again with --apply and CONFIRM_PROJECT_REF=$ref, which runs:"
  printf '  %s\n' "${cmd[*]}" >&2
fi
log "what db push would still run:"
supabase db push --linked --dry-run

if $diff; then
  log "checking for drift between the migration files and the project (needs Docker)"
  out=$(mktemp)
  trap 'rm -f "$out"' EXIT
  if supabase db diff --linked --schema public > "$out"; then
    if grep -vE '^[[:space:]]*(--.*)?$' "$out" | grep -q .; then
      log "DRIFT: the project's public schema differs from the migrations:"
      cat "$out"
      log "turn the wanted changes into a new migration (supabase db diff --linked --schema public -f <name>) or undo them in the project."
      exit 3
    fi
    log "no drift in the public schema"
  else
    fail "supabase db diff failed (is Docker running?)"
  fi
fi
