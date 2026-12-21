#!/bin/zsh
# The staging copy of climbOS: its own Convex project, Fly app and Vercel Preview address. Never production.
#   scripts/staging.sh deploy          backend, runner and website to staging, then the staging address
#   scripts/staging.sh prepare-smoke   makes the smoke test's account on staging and keeps its sign-in in .env.staging
#   add --dry-run to either            checks .env.staging and prints the steps without deploying anything
# The values live in .env.staging at the repository root (git ignores it); scripts/staging.env.example lists them.
# Then: fly scale count 1 -a climbos-runner-staging, pnpm --filter @climbos/runner smoke
set -euo pipefail
ROOT=${0:A:h:h}
FILE=${STAGING_ENV_FILE:-$ROOT/.env.staging}
# The Vercel project link. Real runs use the repository's own .vercel/project.json; the tests point this at a fake.
LINK=${STAGING_VERCEL_PROJECT:-$ROOT/.vercel/project.json}
# The only names allowed. apps/runner/test/staging-names.ts keeps the same list.
STAGING=staging.climbos.app RUNNER_APP=climbos-runner-staging RUNNER_HOST=climbos-runner-staging.fly.dev PROD_BACKEND=dynamic-jellyfish-88
step() { print -P "%B$1%b"; }
fail() { print -u2 "error: $1"; exit 1; }
usage() { print -u2 "Usage: scripts/staging.sh deploy|prepare-smoke [--dry-run]"; exit 2; }
# The host in an address: lowercased, without the scheme, path, trailing dot or a stray carriage return. A port stays, so it never matches.
hostof() { local s=${1//$'\r'/}; s=${s:l}; [[ "$s" == [a-z]*://* ]] && s=${s#*://}; s=${s%%[/?#]*}; while [[ "$s" == *. ]]; do s=${s%.}; done; print -r -- "$s"; }

command=${1:-} dry=${2:-}
[[ "$command" == deploy || "$command" == prepare-smoke ]] || usage
[[ -z "$dry" || "$dry" == --dry-run ]] || usage

# Reads .env.staging without running it: a deploy key holds a | that a shell would take for a pipe.
typeset -A cfg
if [[ -f "$FILE" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line//$'\r'/}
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

key=${cfg[CONVEX_DEPLOY_KEY]} cloud=${cfg[STAGING_CLOUD_URL]}
# Only staging's own names, so nothing can point at production's website, runner or backend.
[[ "$(hostof "${cfg[STAGING_HOST]}")" == "$STAGING" ]] || fail "STAGING_HOST must be $STAGING. Staging never uses the production website."
[[ "$(hostof "${cfg[STAGING_RUNNER_URL]}")" == "$RUNNER_HOST" ]] || fail "STAGING_RUNNER_URL must be https://$RUNNER_HOST. Staging never uses the production runner."
[[ "$key" == *$PROD_BACKEND* || "$cloud" == *$PROD_BACKEND* ]] && fail "That names the production backend ($PROD_BACKEND). Use staging's values."
[[ "$key" == prod:*\|* ]] || fail "CONVEX_DEPLOY_KEY must be a production deploy key of the staging project (it starts with prod:)."
deployment=${${key#prod:}%%\|*} cloudhost=$(hostof "$cloud")
[[ "$deployment" =~ '^[a-z0-9-]+$' && ( "$cloudhost" == "$deployment.convex.site" || "$cloudhost" == "$deployment.convex.cloud" ) ]] \
  || fail "CONVEX_DEPLOY_KEY and STAGING_CLOUD_URL name different deployments ($deployment and $cloud)."
cloud=https://$cloudhost runner=https://$RUNNER_HOST site=https://$STAGING
grep -qx "app = \"$RUNNER_APP\"" "$ROOT/apps/runner/fly.staging.toml" || fail "apps/runner/fly.staging.toml doesn't name $RUNNER_APP."

# Prints a step, then runs it unless this is a dry run. The deploy key is passed in the environment, never printed.
run_step() { local what=$1 shown=$2; shift 2; step "$what"; print "  $shown"; [[ -n "$dry" ]] || "$@"; }
convex() { (cd "$ROOT/apps/cloud" && env -u CONVEX_DEPLOYMENT CONVEX_DEPLOY_KEY="$key" npx convex "$@"); }
fly_staging() { (cd "$ROOT" && fly deploy -c apps/runner/fly.staging.toml --ha=false -a $RUNNER_APP); }
healthy() { local n; for n in {1..20}; do curl -fsS -o /dev/null --max-time 10 "$runner/health" && return 0; sleep 6; done; fail "The staging runner didn't answer at $runner/health."; }

if [[ "$command" == deploy ]]; then
  step "Deploying staging: backend $deployment, runner $RUNNER_APP, website $site"
  run_step "1. The backend" "npx convex deploy (in apps/cloud, with the staging key)" convex deploy
  run_step "2. The runner" "fly deploy -c apps/runner/fly.staging.toml --ha=false -a $RUNNER_APP" fly_staging
  run_step "   Checking it" "curl $runner/health" healthy
  run_step "   Stopping it until a smoke run" "fly scale count 0 -a $RUNNER_APP --yes" fly scale count 0 -a $RUNNER_APP --yes

  # The website goes up from a clean copy of HEAD: only committed files, so no env file, .claude or .superpowers
  # can be uploaded. .vercelignore is the second guard. The env file was read from outside the copy.
  [[ -f "$LINK" ]] || fail "The Vercel project isn't linked here. Run vercel link at the repository root."
  src=$(mktemp -d "${TMPDIR:-/tmp}/climbos-staging.XXXXXX")
  rmdir "$src"
  cleanup() { git -C "$ROOT" worktree remove --force "$src" 2>/dev/null || rm -rf "$src"; git -C "$ROOT" worktree prune; }
  trap cleanup EXIT
  git -C "$ROOT" worktree add --detach --quiet "$src" HEAD
  [[ -f "$src/.vercelignore" ]] || fail "HEAD has no .vercelignore. Commit it first."
  envs=$(cd "$src" && find . -name '.env*' ! -name '.env.example' -not -path './.git' | wc -l | tr -d ' ')
  (( envs == 0 )) || fail "The deploy source has $envs env files in it. Take them out of git first."
  mkdir -p "$src/.vercel" && cp "$LINK" "$src/.vercel/project.json"
  step "   Deploy source: a clean copy of HEAD at $src, $envs env files"

  # Pinned on the deployment itself, at build and at run time, so a Preview can never point at production
  # whatever the project's Preview env vars say. The secrets (WEB_SECRET, RENDER_SECRET) stay Preview env vars.
  pins=()
  for pair in CLOUD_URL=$cloud RUNNER_URL=$runner SITE_URL=$site CLIMBOS_ENV=staging; do pins+=(-b "$pair" -e "$pair"); done
  step "3. The website, as a Preview deployment"
  print "  vercel deploy --yes --target=preview ${pins[*]}"
  url=https://preview.example.vercel.app
  [[ -n "$dry" ]] || url=$(cd "$src" && vercel deploy --yes --target=preview $pins)
  [[ "$url" == https://*.vercel.app ]] || fail "Vercel didn't answer with a deployment address: $url"
  run_step "4. The staging address" "vercel alias set $url $STAGING" vercel alias set "$url" "$STAGING"
  step "Staging is at $site. The runner is stopped: fly scale count 1 -a $RUNNER_APP before a smoke run."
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
step "The smoke test's sign-in is in $FILE. Run: fly scale count 1 -a $RUNNER_APP, then pnpm --filter @climbos/runner smoke"
