#!/usr/bin/env bash
# Copies the worker's secrets to Fly.io without printing any of them.
# Run from the repository root:  bash scripts/worker-secrets.sh
#
# 1. Pulls the web app's production variables from Vercel into a private temp file.
# 2. Asks for the climbos-prod database password (typed, never shown) and builds DATABASE_URL.
# 3. Stages them as Fly secrets on climbos-worker (they apply on the next deploy).
# 4. Deletes the temp file.
#
# Sensitive Vercel variables can't be pulled back: the script names any that came
# back empty so you can set them with `fly secrets set --stage --app climbos-worker NAME=...`.
set -euo pipefail

APP="${FLY_APP:-climbos-worker}"
PROJECT_REF="${SUPABASE_REF:-hseicaenjxcsitujchxv}"
SCOPE="${VERCEL_SCOPE:-faisalibnislam}"

# Same names on both sides, plus NEXT_PUBLIC_SUPABASE_URL -> SUPABASE_URL.
NAMES="APP_URL CONNECTIONS_KEY UNSUBSCRIBE_SECRET SUPABASE_SECRET_KEY GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET PAGESPEED_API_KEY \
MICROSOFT_CLIENT_ID MICROSOFT_CLIENT_SECRET META_APP_SECRET GOOGLE_ADS_DEVELOPER_TOKEN BLUESKY_OAUTH_PRIVATE_KEY \
SHOPIFY_API_KEY SHOPIFY_API_SECRET STRIPE_CLIENT_ID STRIPE_SECRET_KEY LIVOFORM_CLIENT_ID LIVOFORM_URL \
RESEND_API_KEY JOURNEYS_FROM_EMAIL BETTERCONTACT_API_KEY REACHER_URL REACHER_SECRET SENTRY_DSN"

umask 077
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cd "$(dirname "$0")/../apps/web"
echo "Pulling production variables from Vercel…"
vercel env pull "$TMP/vercel.env" --environment=production --yes --scope "$SCOPE" >/dev/null 2>&1

printf "climbos-prod database password (Supabase > Project Settings > Database): "
read -rs DB_PASSWORD
echo
[ -n "$DB_PASSWORD" ] || { echo "No password given, stopping."; exit 1; }

DB_PASSWORD="$DB_PASSWORD" NAMES="$NAMES" PROJECT_REF="$PROJECT_REF" node -e '
const fs = require("node:fs");
const { parseEnv } = require("node:util");
const src = parseEnv(fs.readFileSync(process.argv[1], "utf8"));
const out = [];
const empty = [];
const put = (name, value) => {
  if (value === undefined) return;
  if (value === "") { empty.push(name); return; }
  // fly secrets import takes the rest of the line as the value, and """…""" for multi-line values.
  out.push(/[\r\n]/.test(value) ? `${name}="""${value}"""` : `${name}=${value}`);
};
for (const n of process.env.NAMES.split(/\s+/).filter(Boolean)) put(n, src[n]);
put("SUPABASE_URL", src.SUPABASE_URL ?? src.NEXT_PUBLIC_SUPABASE_URL);
const pw = encodeURIComponent(process.env.DB_PASSWORD);
put("DATABASE_URL", `postgresql://postgres:${pw}@db.${process.env.PROJECT_REF}.supabase.co:5432/postgres?sslmode=require`);
fs.writeFileSync(process.argv[2], out.join("\n") + "\n");
console.log("Staging " + out.length + " secrets: " + out.map((l) => l.split("=")[0]).join(", "));
if (empty.length) console.log("Came back empty from Vercel (sensitive), set these by hand: " + empty.join(", "));
' "$TMP/vercel.env" "$TMP/fly.env"
unset DB_PASSWORD

fly secrets import --stage --app "$APP" < "$TMP/fly.env" >/dev/null
echo "Done. Secrets are staged on $APP; they apply on the next deploy."
