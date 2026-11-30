# Reacher on Fly

Email checks (does this mailbox exist?) for climbOS: [Reacher](https://github.com/reacherhq/check-if-email-exists)
on one small Fly machine. It needs outbound port 25 from a clean IP, so it stays on a server even though
climbOS itself runs on the team's Macs. The machine sleeps when idle and Fly's proxy wakes it on the first
request (`auto_stop_machines` / `auto_start_machines`, `min_machines_running = 0`), so it costs almost nothing
between enrichment runs. The first check after a sleep takes a few seconds; climbOS waits, retries and shows
"Waking the email checker".

It is public over HTTPS at `https://climbos-reacher.fly.dev`, and every request must carry Reacher's header
secret (`x-reacher-secret`, set on the server as `RCH__HEADER_SECRET`). Requests without it are refused.

## Deploy (owner)

From the repository root, signed in with `fly auth login`:

```sh
# 1. A long random secret for the header (keep it: you paste it into the admin console in step 4).
REACHER_SECRET="$(openssl rand -hex 32)"; echo "$REACHER_SECRET"
fly secrets set RCH__HEADER_SECRET="$REACHER_SECRET" --app climbos-reacher --stage

# 2. Deploy the public, sleeping service (one machine).
fly deploy --config apps/reacher/fly.toml --ha=false

# 3. Public addresses, if the app has none yet (it used to be private), and exactly one machine.
fly ips list --app climbos-reacher
fly ips allocate-v4 --shared --app climbos-reacher   # only if no v4 is listed
fly ips allocate-v6 --app climbos-reacher            # only if no v6 is listed
fly scale count 1 --app climbos-reacher --yes

# 4. Check it answers (the first call wakes it; expect a JSON verdict).
curl -sS -X POST https://climbos-reacher.fly.dev/v1/check_email \
  -H "content-type: application/json" -H "x-reacher-secret: $REACHER_SECRET" \
  -d '{"to_email":"someone@example.com"}'
```

Then in climbOS, **Admin › API keys › Add a key**: provider **Reacher**, key
`https://climbos-reacher.fly.dev <the secret>` (the address, a space, then the secret). The worker, the Mac app
and inline enrichment read it from there; `REACHER_URL` and `REACHER_SECRET` in the environment are only a
fallback.

If checks come back "unknown" for every address, Fly may be blocking outbound port 25 for the organisation:
ask Fly support to allow SMTP for `climbos-reacher`.

To rotate the secret: run step 1 again without `--stage` (Fly restarts the machine), then replace the Reacher
key in Admin › API keys.
