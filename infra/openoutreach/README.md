# climbOS managed sending (OpenOutreach) — retired

> **Retired (2026-12-01).** climbOS is a local Mac app and managed sending now goes through the outreach engine (SMTP and IMAP from the worker, no Python): see `docs/outreach.md` "Managed sending". This bridge was never deployed; it remains only for reference and for batches made before the engine, which the Mac app never has.

One private copy of [OpenOutreach](https://github.com/eracle/OpenOutreach)'s sending half for the whole platform, with a small bridge in front so the climbOS worker can hand it approved outreach batches from every workspace and read back what happened. Customers never see any of this: on their Outreach page it is just "climbOS managed sending". A workspace can instead connect its own Gmail or Outlook with one click; then the worker sends through the Gmail API or Microsoft Graph and this service isn't involved (`apps/worker/src/tasks/own-mailbox.ts`).

- `Dockerfile`: OpenOutreach's sending half (OpenOutSend), pinned, plus the bridge.
- `fly.toml`: the one private Fly app. No public ports, one encrypted volume.
- `bridge/`: the authenticated control API (Python standard library only) and its tests.

## What it does, and what it doesn't

OpenOutreach is two programs: **OpenOutFind** finds and qualifies B2B leads from a licensed data provider, and **OpenOutSend** emails them from mailboxes it owns and reads the replies. In July 2026 upstream removed all of its LinkedIn automation; the current project is browserless, with no social-network account and no scraping.

So in climbOS:

- **Outreach is email from a pool of climbOS sending mailboxes**, over SMTP with app passwords, with replies read over IMAP. Nothing goes through Resend (Resend bans cold outreach), and the bridge refuses to start if `OUTSEND_TRANSPORT` is anything other than `mailbox`.
- **Each workspace's own name and address.** Every message shows "&lt;sender name&gt; via climbOS" as the From name (the sending address is a pool mailbox), and ends with the business's sender name and postal address from its business profile, then a signed unsubscribe link.
- **There is no LinkedIn sign-in anywhere.** Nothing here, in OpenOutreach or in climbOS logs in to LinkedIn, drives a browser or messages anyone there.
- **climbOS writes the emails and the workspace owner approves them.** Each batch becomes an OpenOutSend sequence of `.email.j2` steps that only print text climbOS rendered, so what is sent is exactly the approved text. No language model writes or answers anything.
- **Replies come back to the right workspace.** OpenOutSend reads the pool mailboxes, matches each reply to its thread, stops that person's remaining steps and doesn't answer (`OUTSEND_REPLIES=hold`). climbOS shows the reply on the batch and notifies the workspace's editors, who answer from their own email. A worded "stop" suppresses the address.
- **OpenOutSend's own follow-ups are off** (`OUTSEND_FOLLOW_UPS=off`). The only follow-ups are the ones in the approved batch.

## One bridge, many workspaces

- **Namespaced sequences.** Each batch is a sequence folder named `climbos-<workspace id>--<batch id>`. Every lead route is under `/v1/workspaces/<workspace id>/…` and only touches that workspace's folders: results, stops and pushes for one workspace can't see or change another's people, even with a guessed id. A batch id that already exists under another workspace is refused (409).
- **One store, one lock.** OpenOutSend allows one job per store at a time, so all workspaces share one pass every 10 minutes. The worker pushes each workspace's people within its own daily limit and within what the pool can carry that day, fewest-sent workspaces first.
- **The mailbox pool.** OpenOutSend already treats every mailbox row in a store as a pool: a first email goes from the free box with the most headroom, and every later step stays on the box its thread started from. The admin console lists the boxes; the worker hands them to the bridge with `PUT /v1/mailboxes` (an app password only until the bridge has connected that box, which it checks with an SMTP login). Each box gets a cap: the smaller of the admin's daily cap and its warm-up stage (5, 10, 20, 30, 40 new people a day). The bridge wraps `Mailbox.capacity` so OpenOutSend's own measured warm-up ramp still applies and the smaller number wins; a box the worker didn't list gets 0. The worker moves a box up a stage after a clean week with real volume and pauses one with 8% bounces or 5% opt-outs.
- **Suppression.** OpenOutSend's suppression list is per store, so here it is platform-wide: an opt-out or bounce on any managed email stops all managed email to that address, and the worker mirrors it into climbOS's platform suppression list (which every channel checks). A workspace's own do-not-contact list only stops that workspace's people; it is never written to OpenOutSend's permanent list.
- **One business per address at a time.** The worker won't push an address that another workspace pushed through managed sending in the last 30 days, so the shared pool never mails one person for two businesses in a month.

| Route | What it does |
| --- | --- |
| `GET /healthz` | Liveness for Fly. No token; answers only `{"ok": true}`. |
| `GET /v1/health` | Whether it can send, each pool box's cap, measured limit and sends today, which climbOS wrappers are active, versions. |
| `PUT /v1/mailboxes` | The pool: each box's address and cap, plus an app password (and SMTP/IMAP hosts) for boxes the bridge hasn't connected. |
| `POST /v1/workspaces/<ws>/batches/<batch>/leads` | Writes the batch's sequence folder (once; it can't change) with its From name, and ingests the people with their rendered emails. |
| `POST /v1/workspaces/<ws>/stop` | Stops that workspace's people; `suppress` also puts the address on the permanent platform-wide list. |
| `POST`, `GET`, `DELETE /v1/workspaces/<ws>/hold` | Holds every send for that workspace (the worker does this while the workspace has outreach paused), reads the hold, or lifts it. Lifting restarts only what the hold stopped. |
| `POST /v1/send` | One OpenOutSend pass over the whole pool: read mail, send what is due. Then suppresses anyone who asked to stop in words. |
| `POST /v1/workspaces/<ws>/results` | That workspace's people: emailed, replied (first 500 characters of the new text), asked to stop, bounced, finished, and which box sent. |

Every `/v1` route needs `Authorization: Bearer <BRIDGE_TOKEN>`, compared in constant time. Logs carry counts and shortened ids, never addresses, message text, passwords or the token.

The bridge calls the same functions OpenOutSend's CLI calls (`ingest`, `check_ready`, `run_send_pass`, `suppress_email`, `Mailbox.objects.create_verified`) under one lock, and wraps two internals (`Mailbox.capacity` for caps, `emails.sender._build_message` for the From name). That is why the version is pinned exactly; `/v1/health` reports whether both wrappers applied, and the admin console shows a warning if one didn't.

## Set it up (platform staff, once)

You need the Fly CLI, signed in to the same organisation as `climbos-worker` (Fly's private network is per organisation).

1. **Create the app, its volume and its token:**

   ```sh
   cd infra/openoutreach
   fly apps create climbos-outreach --org <your-org>
   fly volumes create openoutreach_data --app climbos-outreach --region iad --size 1
   fly secrets set --app climbos-outreach BRIDGE_TOKEN="$(openssl rand -hex 32)"
   ```

   Copy the token before closing the terminal (`fly secrets` can't show it again). Optional: `OUTSEND_OPERATOR_COUNTRY` (sets the sending window's time zone; default from OpenOutSend) and `OUTSEND_OPERATOR_EMAIL` (blind-copies every send to one address; leave unset).

2. **Deploy** (one machine; OpenOutSend allows one job per store):

   ```sh
   fly deploy --ha=false
   fly logs --app climbos-outreach      # expect "listening on [::]:8080"
   ```

   Don't allocate public IPs for this app.

3. **Sending domains and mailboxes.** Use one or more dedicated sending domains (never climbos.app itself), each with SPF, DKIM and DMARC, and a few mailboxes per domain (Google Workspace by default; others need SMTP and IMAP hosts). Create an app password for each.

4. **Admin console → Outreach:** save the bridge URL `http://climbos-outreach.internal:8080` and the token, add each mailbox (address, app password, daily cap, warm-up stage 1), set the default and maximum daily limits, and switch managed sending on. Press **Check now**; the worker asks `/v1/health`, hands over the pool, and the page shows each box as connected.

## How a batch is sent

1. Someone builds a batch from a lead list (business contacts with an email, verified by default, not unsubscribed or on a do-not-contact list, not in another batch in the last 90 days, up to 500).
2. They write the opener and up to two follow-ups and ask for approval. The approval pins a hash of the people, the emails, the footer (sender name and postal address from the business profile) and the channel (managed, or the connected Gmail/Outlook address). Only the workspace owner can approve. Changing anything while it waits expires the request; changing the footer after approval stops the batch from sending.
3. Every 10 minutes the worker re-checks the approval, renders each person's emails, and pushes at most the workspace's daily limit of new people (UTC day), none while earlier ones still wait for a first email. OpenOutSend applies its own guards: its sending window, working days, spacing between sends, and each box's daily cap.
4. Follow-ups go after the approved number of working days, in the same thread from the same box, and stop as soon as someone replies, bounces or asks to stop.
5. Results come back into climbOS: the batch page, each person's activity history, `contacts.outreach_status`, a notification for replies, the workspace's do-not-contact list for opt-outs, invalid email status and the platform list for bounces.

Pausing outreach in a workspace stops new people at once; people already started still get their follow-ups unless the batch is cancelled.

## Data and deletion

The volume holds OpenOutSend's SQLite store (the people pushed to it, the rendered emails, a copy of every message sent and received in those threads, the pool's mailbox rows with their app passwords) and `climbos-pool.json` (each box's cap). Fly volumes are encrypted at rest; `fly.toml` keeps 7 daily snapshots. Treat the app like the database. OpenOutSend never deletes its suppression list, by design. When a workspace is deleted its people stay in the store until the platform runs a cleanup; a deletion request for one person should also be applied here.

## Legal, deliverability and terms-of-service risk

This is a summary, not legal advice. Each business is the sender and the data controller for its outreach; climbOS runs the sending infrastructure.

- **Shared reputation.** Every workspace on managed sending shares the pool's domains. One business sending to bad lists can hurt everyone's delivery, which is why caps are low, warm-up is slow, bounces and opt-outs pause boxes and go on the platform list, and verified emails are the default. Keep the pool on domains that aren't climbos.app, watch Google Postmaster Tools and Microsoft SNDS, and retire domains that get listed.
- **Mailbox providers.** Google Workspace and Microsoft 365 allow sending from your own accounts but suspend accounts for spam complaints or bulk unsolicited mail; their terms are written for a business's own mail, so a shared pool for many businesses is at the edge of what they allow. Consider a provider built for outbound (dedicated sending infrastructure) before volume grows. Google's bulk-sender rules (one-click unsubscribe, complaint rate under 0.3%) apply once a domain sends about 5,000 messages a day to Gmail; stay far below that.
- **United States (CAN-SPAM).** Cold B2B email is allowed if it is honest (accurate From and subject), says how to opt out, includes a postal address, and honours opt-outs within 10 business days. climbOS adds the business's postal address and a signed unsubscribe link; OpenOutSend adds "reply stop" and a List-Unsubscribe header; opt-outs are honoured on the next pass.
- **United Kingdom (PECR and UK GDPR).** Emailing corporate subscribers without consent is allowed under PECR, but not sole traders or some partnerships. Under UK GDPR the business needs a legitimate-interests assessment, must tell people where it got their data within a month, and must offer an opt-out every time.
- **European Union.** Rules differ by country; several (for example Germany) need prior consent even for B2B email.
- **Canada (CASL)** and **Australia (Spam Act)** need consent (implied or inferred consent can cover a conspicuously published business address relevant to the role), sender identification and a working unsubscribe.
- **Every managed message** ends with "Sent with OpenOutreach", added by OpenOutSend and impossible to turn off. It carries no link or tracking.

climbOS's plan lists a data-protection review of UK and Canada outbound rules before this ships (docs/Plan.md, open questions).

## Licences

OpenOutreach and OpenOutSend are Apache-2.0 (© their authors); the image installs OpenOutSend unchanged from PyPI. The bridge in `bridge/` is part of climbOS (AGPL-3.0-or-later).

## Tests

```sh
python3 -m unittest discover -s infra/openoutreach/bridge -v
```

They cover the bridge's HTTP layer, validation and helpers with a fake engine, not OpenOutSend itself. Before relying on an upgrade, run one pass against a test mailbox you own and check `/v1/health` reports both wrappers as applied.
