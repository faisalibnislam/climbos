# The climbOS cloud device (headless engine on Fly.io)

"Cloud fallback always": scheduled sending must not stop when every Mac sleeps. The cloud device is the Mac app's own
Rust engine built without Tauri (`climbos-engine`, Cargo feature `engine`), running as a standby member of the team on
one small Fly.io machine. It is built and tested; it is **not deployed** until the owner follows the steps below.

## What it does, and what it doesn't

- Joins the team as a device of kind `cloud` with the team bundle from Admin › Devices › **Set up cloud sending**
  (secret `CLIMBOS_TEAM_JSON`). It syncs through the relay like any Mac (sealed changes, pull and push). It never
  signs in as a person and has no local network, window, or browser.
- Asks the relay for the **sending lease as a standby**: the relay grants it only while no Mac holds it (the chosen
  sending Mac's lease ran out: the Mac is off or asleep). It asks only after a sync round with the relay worked in
  the last 90 seconds, and holds nothing while the relay can't be reached.
- When the chosen Mac asks again, the relay refuses the cloud device's renewal. The cloud device stops taking jobs,
  asks running ones to stop at their next step, pushes what it sent, and the Mac has the lease back within about 20
  seconds.
- Runs only cloud work, and only while it holds the lease (`ENGINE_KINDS` in `apps/mac/src-tauri/src/engine.rs`):
  outreach scheduling and sending, reply/bounce reading, unsubscribe pulls, mailbox health, warm-up, seeds, DMARC,
  the daily domain check, journeys, webhooks, notification emails, digests, task reminders, due social posts, and
  approved ad launches and the ads spend guard.
- Never runs the Directory, enrichment or other paid lookups, local AI models, intelligence watches, imports or site
  checks. Those wait for a Mac. Reply labelling falls back to its rules, because no local model runs here.
- Every send is still one an Owner or Admin approved in the app. The cloud device only runs what was approved and
  synced to it.
- Admin › Devices and the Mac's sync center list the cloud device as "Cloud device" and show **Sending now** while it
  holds the lease. It can't be chosen as the sending Mac.

## How it is built

- `apps/relay/Dockerfile`: a Rust build stage (`cargo build --release --locked --no-default-features --features engine
  --bin climbos-engine`), then the official `postgres:19` image (Debian 13) with the binary and `supabase/migrations`.
- **PostgreSQL runs inside the machine** on the Fly volume (`/data/postgres`), supervised by the engine exactly as on
  the Mac (`src/postgres.rs`: Unix socket, no network port, migrations at start, clean checkpoint on stop). One
  machine and one volume are cheaper and simpler than a separate Fly Postgres cluster, and the cloud device runs the
  same code path as the Macs. The data is a copy of the team's synced data; if the volume is lost, a new one fills
  again from the relay.
- `apps/relay/engine-entrypoint.sh` hands the volume to the `climbos` user and runs the engine as that user
  (PostgreSQL refuses root).
- `apps/relay/fly.toml`: one `shared-cpu-1x` machine with 1 GB of memory, always on (no public service, so nothing
  stops it for being idle), the volume `climbos_data` at `/data`, `TZ` for the cron clock.

## Deploy (the owner)

Needs `flyctl` and a Fly.io account. Run from the repo root on the `cloud-engine` branch (or main once merged).
Fly builds the image on its own builders, so Docker isn't needed locally.

1. **Create the app** (pick your own name; put it in `apps/relay/fly.toml` as `app = "…"`, and choose
   `primary_region` near your team):

   ```bash
   fly apps create climbos-engine
   ```

2. **Create the volume** in the same region:

   ```bash
   fly volumes create climbos_data --size 1 --region iad -a climbos-engine
   ```

3. **Make the team bundle**: in the Mac app, Admin › Devices › **Set up cloud sending** (Owner or Admin). Copy it.
   It contains the team key: never paste it in chat or email.

4. **Set the secrets** (the bundle, and the provider keys the Mac's release build uses for the same features, so
   mailbox and ad tokens refresh):

   ```bash
   fly secrets set -a climbos-engine CLIMBOS_TEAM_JSON='<the bundle>'
   fly secrets set -a climbos-engine GOOGLE_CLIENT_ID=… GOOGLE_CLIENT_SECRET=… MICROSOFT_CLIENT_ID=… MICROSOFT_CLIENT_SECRET=…
   # only if you use them: RESEND_API_KEY, GOOGLE_ADS_DEVELOPER_TOKEN, META_APP_SECRET, LINKEDIN_CLIENT_ID/SECRET,
   # BLUESKY_OAUTH_PRIVATE_KEY, OUTREACH_TRACKING_BASE
   ```

   Set `TZ` in `fly.toml` (`[env]`) to your team's time zone, for example `Europe/London`.

5. **Deploy**:

   ```bash
   fly deploy . -c apps/relay/fly.toml --dockerfile apps/relay/Dockerfile
   ```

6. **Check it**:

   ```bash
   fly logs -a climbos-engine            # "climbOS cloud engine … starting", "job runner ready …"
   fly ssh console -a climbos-engine -C "climbos-engine status"
   ```

   `status` prints the device id, `holdsLease`, the lease holder, sync state and running jobs (no keys). While a
   Mac is the sending Mac and on, `holdsLease` is `false` and the Mac's sync center shows the cloud device standing
   by. Quit climbOS on the sending Mac (or let it sleep): within about two minutes the log says "sending lease held
   by this device" and the sync center on another Mac shows the cloud device **Sending now**. Open climbOS on the
   sending Mac again: the log says "sending lease given back" and the Mac sends again.

## Cost

About **$7–12 a month**: one always-on `shared-cpu-1x` machine with 1 GB (about $6–7), a 1 GB volume (about $0.15),
plus outbound traffic and Fly's remote builds. Raise `memory` only if the logs show it running out.

## Stopping or replacing it

- `fly scale count 0 -a climbos-engine` stops it; the Macs carry on as before (nothing sends while every Mac is off).
- A new bundle makes a new device id. The engine refuses a volume that belongs to another team or device, so start
  a new volume (`fly volumes create`) when you change the bundle.
