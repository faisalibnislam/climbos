# OpenOutreach for climbOS

One private copy of [OpenOutreach](https://github.com/eracle/OpenOutreach) per workspace, with a small bridge in front so the climbOS worker can hand it approved outreach batches and read back what happened.

- `Dockerfile`: OpenOutreach's sending half (OpenOutSend), pinned, plus the bridge.
- `fly.toml`: a template for one private Fly app per workspace. No public ports, one encrypted volume.
- `bridge/`: the authenticated control API (Python standard library only) and its tests.

## What it does, and what it doesn't

OpenOutreach is two programs: **OpenOutFind** finds and qualifies B2B leads from a licensed data provider, and **OpenOutSend** emails them from the owner's own mailbox and reads the replies. In July 2026 upstream removed all of its LinkedIn automation (browser, profile visits, connection requests, LinkedIn messages); the current project describes itself as browserless, with no social-network account and no scraping.

So in climbOS:

- **Outreach is email from the owner's own mailbox**, over SMTP with an app password, with replies read over IMAP. Nothing goes through Resend (Resend bans cold outreach), and the bridge refuses to start if `OUTSEND_TRANSPORT` is anything other than `mailbox`.
- **There is no LinkedIn sign-in anywhere.** Nothing here, in OpenOutreach or in climbOS logs in to LinkedIn, drives a browser, visits profiles, sends connection requests or messages on LinkedIn. climbOS never asks for, stores or types a LinkedIn password. A contact's LinkedIn URL is kept as a link for the owner. If the owner wants to connect with someone on LinkedIn, they do it themselves, by hand, in their own browser.
- **climbOS writes the emails and the owner approves them.** Each batch becomes an OpenOutSend sequence of `.email.j2` steps that only print text climbOS rendered, so what is sent is exactly the approved text. No language model writes or answers anything.
- **Replies are left to the owner.** OpenOutSend reads the reply, stops that person's remaining steps and does not answer (`OUTSEND_REPLIES=hold`). The owner answers from their own mailbox as usual. A worded "stop", "unsubscribe" or "remove me" suppresses the address for good, and climbOS adds it to the workspace's do-not-contact list.
- **OpenOutSend's own follow-ups are off** (`OUTSEND_FOLLOW_UPS=off`). The only follow-ups are the ones in the approved batch.

OpenOutFind (lead finding through BetterContact) isn't in the image yet. climbOS's own lead finding and enrichment fill the lists.

## Why a bridge

OpenOutreach has no API, no daemon and no web surface on purpose: it is a CLI that runs a bounded job against a SQLite store and exits, and only one job may touch a store at a time. Driving it by shelling out from the worker would mean running it somewhere the worker can reach, passing JSON Lines through stdin, parsing narration from stderr, and losing the per-lead answers the CLI only prints as counts.

The bridge runs in the same container as OpenOutSend and calls the same functions its CLI calls (`ingest`, `check_ready`, `run_send_pass`, `suppress_email`) under one lock, then reads per-lead state straight from OpenOutSend's models. That keeps OpenOutSend's own guarantees (idempotent ingest keyed on `lead_id`, suppression at the door and again at send, the sending window, working days, spacing and warm-up cap) and gives the worker exact, per-person answers. The cost is coupling to OpenOutSend's Python internals, which is why the version is pinned exactly and upgrades are a deliberate step.

| Route | What it does |
| --- | --- |
| `GET /healthz` | Liveness for Fly. No token; answers only `{"ok": true}`. |
| `GET /v1/health` | Whether it can send, which `OUTSEND_*` variables are missing, the mailbox, versions. |
| `POST /v1/batches/<batch>/leads` | Writes the batch's sequence folder (once; it can't change) and ingests the people with their rendered emails. Answers which were stored, suppressed or skipped. |
| `POST /v1/stop` | Stops people (a cancelled batch), and for people on climbOS's do-not-contact list also suppresses the address permanently. |
| `POST /v1/send` | One OpenOutSend pass: read the mailbox, then send what is due within its guards. Then suppresses anyone who asked to stop in words. |
| `POST /v1/results` | Each person's state: emailed, replied (with the first 500 characters of the new text), asked to stop, bounced, finished. |

Every `/v1` route needs `Authorization: Bearer <BRIDGE_TOKEN>`, compared in constant time. Logs carry counts and short batch ids, never addresses, message text or the token.

## Set it up for one workspace

You need the Fly CLI, signed in to the same organisation as `climbos-worker` (Fly's private network is per organisation).

1. **Create the app and its volume** (replace `acme` with the workspace slug, `lhr` with the region nearest the workspace):

   ```sh
   cd infra/openoutreach
   cp fly.toml fly.acme.toml            # then set app = "climbos-oo-acme" in fly.acme.toml
   fly apps create climbos-oo-acme --org <your-org>
   fly volumes create openoutreach_data --app climbos-oo-acme --region lhr --size 1
   ```

2. **Make a mailbox app password.** In the mailbox the owner sends from (Google Workspace: Google Account → Security → 2-Step Verification → App passwords), create an app password for "climbOS outreach". It is not the account password, and it can be revoked there at any time. Use a mailbox on the business's own domain; a separate sending subdomain or a secondary domain protects the main domain's reputation.

3. **Set the secrets.** The owner types these into their own terminal; climbOS never sees the mailbox password:

   ```sh
   fly secrets set --app climbos-oo-acme \
     BRIDGE_TOKEN="$(openssl rand -hex 32)" \
     OUTSEND_MAILBOX_ADDRESS="ann@acme.co.uk" \
     OUTSEND_MAILBOX_PASSWORD="<the app password>" \
     OUTSEND_OPERATOR_NAME="Ann Smith" \
     OUTSEND_OPERATOR_EMAIL="" \
     OUTSEND_OPERATOR_COUNTRY="GB" \
     OUTSEND_SIGNATURE=""
   ```

   - Not on Google Workspace? Also set `OUTSEND_SMTP_HOST`, `OUTSEND_SMTP_PORT`, `OUTSEND_IMAP_HOST`, `OUTSEND_IMAP_PORT` from the provider's settings.
   - `OUTSEND_SIGNATURE=""` because climbOS ends every email with the sender name and postal address from Outreach settings.
   - `OUTSEND_OPERATOR_EMAIL` is an address every send is blind-copied to; leave it empty for none.
   - Copy the `BRIDGE_TOKEN` value before closing the terminal (`fly secrets` can't show it again). You need it in step 5.

4. **Deploy** (one machine; OpenOutSend allows one job per store):

   ```sh
   fly deploy --config fly.acme.toml --ha=false
   fly logs --app climbos-oo-acme      # expect "listening on [::]:8080"
   ```

   Don't allocate public IPs for this app.

5. **Connect it in climbOS.** Leads → Outreach → Connection: URL `http://climbos-oo-acme.internal:8080` and the `BRIDGE_TOKEN`. climbOS seals both with `CONNECTIONS_KEY`. Press **Check now**; the worker asks `/v1/health` (the web app can't reach Fly's private network) and the page shows whether it can send and what is missing. The first check makes OpenOutSend log in to the mailbox over SMTP once to connect it.

6. **Set the outreach settings** (owner only): daily limit, sender name, postal address.

## How a batch is sent

1. Someone builds a batch from a lead list. Only business contacts with an email (verified by default), not unsubscribed, not on the do-not-contact list and not in another batch in the last 90 days are taken, up to 500.
2. They write the opener and up to two follow-ups, with `{{first_name|there}}`-style variables, and ask for approval. The approval pins a hash of the people, the emails and the footer. Only the workspace owner can approve. Changing anything while it waits expires the request; changing the sender details after approval stops the batch from sending.
3. Every 10 minutes the worker checks the approval still matches, renders each person's emails and pushes at most the daily limit of new people per UTC day, and none while earlier ones still wait for their first email. OpenOutSend then applies its own guards: 08:00 to 20:00 in the operator's time zone, Monday to Friday, spacing between sends, and a daily cap it measures from the mailbox's Sent folder, starting at 5.
4. Follow-ups go after the approved number of working days, in the same thread, and stop as soon as someone replies, bounces or asks to stop.
5. Results come back into climbOS: the batch page, each person's activity history and `contacts.outreach_status`. Opt-outs go onto the do-not-contact list; bounced addresses are marked invalid.

Pause outreach in settings to stop pushing and sending at once. Cancel a batch to stop everyone in it.

## Data and deletion

The volume holds OpenOutSend's SQLite store: the people pushed to it, the rendered emails, a copy of every message sent and received in those threads, and the mailbox row, which stores the app password (OpenOutSend needs it for each pass). Fly volumes are encrypted at rest; `fly.toml` keeps 7 daily snapshots. Treat the app like the database: when the workspace is deleted, destroy the app and its volume (`fly apps destroy climbos-oo-acme`), and revoke the app password in the mailbox. OpenOutSend never deletes its suppression list, by design.

## Legal and terms-of-service risk

This is a summary for the owner, not legal advice. The owner is the sender and the data controller.

- **LinkedIn.** LinkedIn's User Agreement forbids bots, scraping and automated activity, including automated connection requests and messages, and LinkedIn restricts or bans accounts that use them. That is why climbOS doesn't automate LinkedIn at all, and why upstream OpenOutreach stopped. Don't add a LinkedIn automation tool to this app.
- **Your mailbox provider.** Google Workspace and Microsoft 365 allow sending from your own account but suspend accounts for spam complaints or bulk unsolicited mail. Keep volumes low (the defaults are low on purpose), send to people your offer is relevant to, and watch bounces and complaints. Google's bulk-sender rules (one-click unsubscribe, complaint rate under 0.3%) apply once a domain sends about 5,000 messages a day to Gmail; stay far below that.
- **United States (CAN-SPAM).** Cold B2B email is allowed if it is honest (accurate From and subject), says how to opt out, includes a postal address, and honours opt-outs within 10 business days. climbOS adds the postal address; OpenOutSend adds "reply stop" and an unsubscribe header; opt-outs are honoured on the next pass.
- **United Kingdom (PECR and UK GDPR).** Emailing corporate subscribers (companies, LLPs, government bodies) without consent is allowed under PECR, but not sole traders or some partnerships, who count as individuals. Under UK GDPR you need a legitimate-interests assessment, must tell people where you got their data within a month (the first email can do it), and must offer an opt-out every time.
- **European Union.** Rules differ by country; several (for example Germany) need prior consent even for B2B email. Don't send to EU addresses without checking the country.
- **Canada (CASL).** Needs consent; implied consent covers an address that was conspicuously published, without a "no unsolicited email" note, and the message must relate to the person's role. Include sender identification, contact details and an unsubscribe that works for 60 days.
- **Australia (Spam Act).** Needs consent; inferred consent can cover a conspicuously published address relevant to the role. Identify the sender and include a working unsubscribe.
- **Every message** ends with "Sent with OpenOutreach", added by OpenOutSend and impossible to turn off. It carries no link or tracking.

climbOS's plan lists a data-protection review of UK and Canada outbound rules before this ships (docs/Plan.md, open questions).

## Licences

OpenOutreach and OpenOutSend are Apache-2.0 (© their authors); the image installs OpenOutSend unchanged from PyPI. The bridge in `bridge/` is part of climbOS (AGPL-3.0-or-later).

## Tests

```sh
python3 -m unittest discover -s infra/openoutreach/bridge -v
```

They cover the bridge's HTTP layer and checks with a fake engine, not OpenOutSend itself. Before relying on an upgrade, run one pass against a test mailbox you own.
