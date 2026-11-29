#!/usr/bin/env bash
# Sets the worker's secrets on Fly.io without printing any of them.
# Run it yourself in a terminal (it asks questions), from anywhere:
#   bash scripts/worker-secrets.sh
#
# 1. Pulls the web app's production variables from Vercel into a private temp file.
#    Vercel never returns "sensitive" variables (they come back as "[SENSITIVE]"),
#    so for each of those the script asks you to paste the value (hidden). Press
#    Enter to skip an optional one.
# 2. Asks for the climbos-prod database password and builds DATABASE_URL.
# 3. Stages everything on climbos-worker (applied on the next deploy) and deletes the temp files.
#
# CONNECTIONS_KEY and UNSUBSCRIBE_SECRET must be exactly the web app's values, or the
# worker can't open stored connections or make unsubscribe links that work.
set -euo pipefail

APP="${FLY_APP:-climbos-worker}"
PROJECT_REF="${SUPABASE_REF:-hseicaenjxcsitujchxv}"
SCOPE="${VERCEL_SCOPE:-faisalibnislam}"

# Copied from Vercel when readable. NEXT_PUBLIC_SUPABASE_URL becomes SUPABASE_URL.
COPY="APP_URL GOOGLE_CLIENT_ID MICROSOFT_CLIENT_ID SHOPIFY_API_KEY STRIPE_CLIENT_ID LIVOFORM_CLIENT_ID LIVOFORM_URL REACHER_URL SENTRY_DSN"
# Asked for when Vercel can't return them. Required ones first.
REQUIRED="CONNECTIONS_KEY SUPABASE_SECRET_KEY UNSUBSCRIBE_SECRET"
OPTIONAL="RESEND_API_KEY GOOGLE_CLIENT_SECRET PAGESPEED_API_KEY MICROSOFT_CLIENT_SECRET META_APP_SECRET GOOGLE_ADS_DEVELOPER_TOKEN \
SHOPIFY_API_SECRET STRIPE_SECRET_KEY BETTERCONTACT_API_KEY REACHER_SECRET COMPANIES_HOUSE_API_KEY SEC_USER_AGENT"

# vercel and node may come from nvm, which non-login shells don't load: fall back to
# the newest nvm-installed Node's bin folder.
if ! command -v vercel >/dev/null 2>&1 || ! command -v node >/dev/null 2>&1; then
  NVM_BIN_DIR="$(ls -d "${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin 2>/dev/null | sort -V | tail -1 || true)"
  [ -n "$NVM_BIN_DIR" ] && PATH="$NVM_BIN_DIR:$PATH"
fi
for tool in vercel fly node; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Can't find '$tool'. Install it or add it to PATH, then run again."; exit 1; }
done

umask 077
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cd "$(dirname "$0")/../apps/web"
echo "Pulling production variables from Vercel…"
if ! vercel env pull "$TMP/vercel.env" --environment=production --yes --scope "$SCOPE" >/dev/null 2>"$TMP/pull.err"; then
  echo "Vercel pull failed:"
  awk 'NF && !/=/' "$TMP/pull.err" | tail -5
  echo "Check 'vercel whoami' and that this folder is linked (apps/web/.vercel), then run again."
  exit 1
fi

# Reads one line from the terminal without showing it.
ask() {
  local prompt="$1" value=""
  printf "%s" "$prompt" > /dev/tty
  IFS= read -rs value < /dev/tty || true
  printf "\n" > /dev/tty
  printf "%s" "$value"
}

# Readable value from the pulled file ("" when missing or [SENSITIVE]).
pulled() {
  NAME="$1" node -e '
    const { parseEnv } = require("node:util");
    const v = parseEnv(require("node:fs").readFileSync(process.argv[1], "utf8"))[process.env.NAME] ?? "";
    process.stdout.write(v === "[SENSITIVE]" ? "" : v);
  ' "$TMP/vercel.env"
}

: > "$TMP/fly.env"
put() { # name value — fly secrets import takes the rest of the line, """…""" for multi-line
  if [[ "$2" == *$'\n'* ]]; then printf '%s="""%s"""\n' "$1" "$2" >> "$TMP/fly.env"; else printf '%s=%s\n' "$1" "$2" >> "$TMP/fly.env"; fi
  STAGED="${STAGED:-}${STAGED:+, }$1"
}

for n in $COPY; do v="$(pulled "$n")"; [ -n "$v" ] && put "$n" "$v"; done
v="$(pulled NEXT_PUBLIC_SUPABASE_URL)"; [ -n "$v" ] && put SUPABASE_URL "$v"
v="$(pulled JOURNEYS_FROM_EMAIL)"; put JOURNEYS_FROM_EMAIL "${v:-hello@climbos.app}"

echo
echo "Paste each value from your password manager (hidden). Required ones can't be skipped."
echo "For CONNECTIONS_KEY and UNSUBSCRIBE_SECRET you can type: new"
echo "  That makes a fresh random value and saves it in Vercel production too (replacing the old one)."
echo "  Only do this when you don't have the current value: anything sealed or signed with the old one stops working."
REPLACED_IN_VERCEL=""
for n in $REQUIRED; do
  v="$(pulled "$n")"
  while [ -z "$v" ]; do v="$(ask "$n (required): ")"; done
  if [ "$v" = "new" ] && { [ "$n" = "CONNECTIONS_KEY" ] || [ "$n" = "UNSUBSCRIBE_SECRET" ]; }; then
    v="$(openssl rand -base64 32)"
    printf "%s" "$v" | vercel env add "$n" production --sensitive --force --scope "$SCOPE" >/dev/null 2>"$TMP/add.err" || {
      echo "Couldn't save $n in Vercel:"; awk 'NF && !/=/' "$TMP/add.err" | tail -3; exit 1; }
    REPLACED_IN_VERCEL="${REPLACED_IN_VERCEL}${REPLACED_IN_VERCEL:+, }$n"
    echo "  Made a new $n and saved it in Vercel production."
  fi
  put "$n" "$v"
done
for n in $OPTIONAL; do
  v="$(pulled "$n")"
  [ -z "$v" ] && v="$(ask "$n (optional, Enter to skip): ")"
  [ -n "$v" ] && put "$n" "$v"
done

pw=""
while [ -z "$pw" ]; do pw="$(ask "climbos-prod database password (Supabase > Project Settings > Database): ")"; done
put DATABASE_URL "postgresql://postgres:$(DB_PASSWORD="$pw" node -e 'process.stdout.write(encodeURIComponent(process.env.DB_PASSWORD))')@db.${PROJECT_REF}.supabase.co:5432/postgres?sslmode=require"
unset pw v

fly secrets import --stage --app "$APP" < "$TMP/fly.env" >/dev/null
echo
echo "Staged on $APP: $STAGED"
[ -n "$REPLACED_IN_VERCEL" ] && echo "Replaced in Vercel production: $REPLACED_IN_VERCEL (redeploy the web app so it uses them)."
echo "Done. They apply on the next deploy."
