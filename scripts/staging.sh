#!/bin/zsh
# The staging copy of climbOS: its own Convex project, Fly app and Vercel Preview address. Never production.
#   scripts/staging.sh deploy          backend, runner and website to staging, then the staging address
#   scripts/staging.sh prepare-smoke   makes the smoke test's account on staging and keeps its sign-in in .env.staging
#   add --dry-run to either            checks .env.staging and prints the steps without running them
# The values live in .env.staging at the repository root (git ignores it); scripts/staging.env.example lists them.
# Then: pnpm --filter @climbos/runner smoke
set -euo pipefail
ROOT=${0:A:h:h}
FILE=${STAGING_ENV_FILE:-$ROOT/.env.staging}
PROD_BACKEND=dynamic-jellyfish-88 PROD_RUNNER=climbos-runner.fly.dev
step() { print -P "%B$1%b"; }
fail() { print -u2 "error: $1"; exit 1; }
usage() { print -u2 "Usage: scripts/staging.sh deploy|prepare-smoke [--dry-run]"; exit 2; }

command=${1:-} dry=${2:-}
[[ "$command" == deploy || "$command" == prepare-smoke ]] || usage
[[ -z "$dry" || "$dry" == --dry-run ]] || usage

# Reads .env.staging without running it: a deploy key holds a | that a shell would take for a pipe.
typeset -A cfg
if [[ -f "$FILE" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" == \#* || "$line" != *=* ]] && continue
    key=${line%%=*} value=${line#*=}
    [[ "$value" == \"*\" ]] && value=${value:1:-1}
    cfg[$key]=$value
  done < "$FILE"
fi

needs=(STAGING_HOST CONVEX_DEPLOY_KEY STAGING_CLOUD_URL STAGING_RUNNER_URL)
missing=()
for name in $needs; do [[ -n "${cfg[$name]:-}" ]] || missing+=$name; done
(( ${#missing} == 0 )) || fail "$FILE is missing ${(j:, :)missing}. Copy scripts/staging.env.example and fill in staging's values."

host=${cfg[STAGING_HOST]#https://} key=${cfg[CONVEX_DEPLOY_KEY]} cloud=${cfg[STAGING_CLOUD_URL]} runner=${cfg[STAGING_RUNNER_URL]}
host=${host%/}
# Nothing here may name production: its backend, its runner or its website.
for value in "$key" "$cloud" "$runner" "$host"; do
  [[ "$value" == *$PROD_BACKEND* || "$value" == *$PROD_RUNNER* ]] && fail "That names production ($PROD_BACKEND or $PROD_RUNNER). Use staging's values."
done
[[ "$host" == climbos.app || "$host" == www.climbos.app ]] && fail "STAGING_HOST is the production website. Use staging.climbos.app."
[[ "$key" == prod:*\|* ]] || fail "CONVEX_DEPLOY_KEY must be a production deploy key of the staging project (it starts with prod:)."
deployment=${${key#prod:}%%\|*}
[[ "$cloud" == https://$deployment.convex.* ]] || fail "CONVEX_DEPLOY_KEY and STAGING_CLOUD_URL name different deployments ($deployment and $cloud)."
grep -qx 'app = "climbos-runner-staging"' "$ROOT/apps/runner/fly.staging.toml" || fail "apps/runner/fly.staging.toml doesn't name climbos-runner-staging."

# Prints a step, then runs it unless this is a dry run. The deploy key is passed in the environment, never printed.
run_step() { local what=$1 shown=$2; shift 2; step "$what"; print "  $shown"; [[ -n "$dry" ]] || "$@"; }
convex() { (cd "$ROOT/apps/cloud" && env -u CONVEX_DEPLOYMENT CONVEX_DEPLOY_KEY="$key" npx convex "$@"); }
fly_staging() { (cd "$ROOT" && fly deploy -c apps/runner/fly.staging.toml --ha=false -a climbos-runner-staging); }

if [[ "$command" == deploy ]]; then
  step "Deploying staging: backend $deployment, runner climbos-runner-staging, website https://$host"
  run_step "1. The backend" "npx convex deploy (in apps/cloud, with the staging key)" convex deploy
  run_step "2. The runner" "fly deploy -c apps/runner/fly.staging.toml --ha=false -a climbos-runner-staging" fly_staging
  step "3. The website, as a Preview deployment"
  print "  vercel deploy --yes --target=preview"
  url=https://preview.example.vercel.app
  [[ -n "$dry" ]] || url=$(cd "$ROOT" && vercel deploy --yes --target=preview)
  [[ "$url" == https://*.vercel.app ]] || fail "Vercel didn't answer with a deployment address: $url"
  run_step "4. The staging address" "vercel alias set $url $host" vercel alias set "$url" "$host"
  step "Staging is at https://$host"
  exit
fi

# prepare-smoke. The answer holds the password, so it goes from Convex to the file without being printed.
step "Making the smoke test's account on $deployment"
print "  npx convex run smoke:prepare (in apps/cloud, with the staging key)"
[[ -n "$dry" ]] && { print "  then SMOKE_EMAIL, SMOKE_PASSWORD and SMOKE_TOTP go into $FILE"; exit; }
answer=$(convex run smoke:prepare)
ANSWER="$answer" node -e '
  const fs = require("node:fs"), file = process.argv[1], a = process.env.ANSWER;
  let r = {};
  try { r = JSON.parse(a.slice(a.indexOf("{"), a.lastIndexOf("}") + 1)); } catch {}
  if (!r.email || !r.password || !r.totp) { console.error("error: smoke:prepare gave no account"); process.exit(1); }
  const set = { SMOKE_EMAIL: r.email, SMOKE_PASSWORD: r.password, SMOKE_TOTP: r.totp };
  const lines = fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "" && !(l.split("=")[0] in set));
  fs.writeFileSync(file, [...lines, ...Object.entries(set).map(([k, v]) => `${k}=${v}`)].join("\n") + "\n", { mode: 0o600 });
  fs.chmodSync(file, 0o600);
' "$FILE"
step "The smoke test's sign-in is in $FILE. Run: pnpm --filter @climbos/runner smoke"
