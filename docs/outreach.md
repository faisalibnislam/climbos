# Outreach engine

Cold email from the mailboxes customers connect themselves (Gmail / Google Workspace and Microsoft 365 / Outlook, one click, as many as they like). Managed (climbOS-pool) sending stays off behind `outreach_managed_enabled`. Built 2026-11-30 on branch `feat/outreach`.

## Where things are

| Part | Where |
|---|---|
| Pure logic (schedules, rotation, fairness, spintax, variants, A/B winner, pre-send checks, reply rules, DSN, DNS, blocklists, DMARC, health, warm-up) | `packages/outreach` |
| Worker engine | `apps/worker/src/outreach/` (`engine.ts` sending, `inbound.ts` replies, `warmup.ts`, `deliverability.ts`, `providers.ts` Gmail and Graph, `imap.ts` staff seeds only, `mime.ts`) |
| Worker tasks | `apps/worker/src/tasks/outreach.ts`, cron in `crontab.ts` |
| Database | `supabase/migrations/20261130260000_outreach_engine.sql` to `20261130300000_outreach_deliverability.sql` |
| App | `apps/web/src/app/app/[slug]/outreach/` (Campaigns, Unibox, Mailboxes, Deliverability), `apps/web/src/app/t/` (tracking), `apps/web/src/app/admin/outreach-engine/` (staff) |
| Tests | `packages/outreach/src/engine.test.ts`, `tests/outreach_engine.test.ts` (PGlite, fake Gmail and Graph) |

## How sending works

- `outreach_tick` (every minute) queues one `outreach_send` job per due mailbox on that mailbox's own queue `outreach_mb:<id>`, ordered fairly across workspaces (one mailbox per workspace in turn) and keyed so a mailbox never has two waiting. A slow or rate-limited provider only slows its own mailbox.
- Each job sends at most one email: a reply someone clicked Send on, else a due follow-up from this mailbox (follow-ups always go from the mailbox that sent the first email), else a follow-on email after a labelled reply, else the next first email from the campaign this mailbox served least recently. Provider matching puts Google-hosted recipients first for Gmail mailboxes and Microsoft-hosted ones for Outlook.
- Then the mailbox waits its minimum gap plus a random extra, inside its sending hours. Limits: the mailbox's daily cold limit (30 by default, at most `outreach_mailbox_daily_max` = 50), the campaign's daily limit, and a provider ceiling (10% of Gmail's 2,000 a day for everything climbOS sends from one mailbox).
- Exactly once: the outgoing `outreach_messages` row is inserted with a unique `idempotency_key` and the person is claimed (`send_token`) before the provider is called. A refusal before sending frees both; any other failure leaves the email "unknown" and it is never sent again until a person checks the Sent folder (`resolve_outreach_send`).
- Nothing cold goes out unless the owner approved the campaign and the approval still matches (the hash covers steps, variants, settings, the mailboxes and each mailbox's sender name and signature at approval), the address was checked (Reacher: valid always, risky only when the campaign allows it, invalid never), and the pre-send checks pass.
- Replies: `outreach_sync` reads each mailbox incrementally (Gmail history, Graph delta), keeps only replies to emails climbOS sent and delivery reports about them, and never stores anything else. Labels come from rules first (opt-outs, legal threats, out of office), then AI; Interested and Meeting booked open a deal; Unsubscribe suppresses the address everywhere at once. Drafted answers are only ever sent when a person clicks Send.

## OAuth scopes and Google's CASA assessment

| Provider | Scopes | Why |
|---|---|---|
| Gmail | `openid`, `email`, `https://www.googleapis.com/auth/gmail.modify` | Send (messages.send accepts gmail.modify), read replies and bounce reports (history, messages.get), and change labels for warm-up (out of spam, important, read). gmail.modify can't delete mail for good. One scope instead of gmail.send + gmail.readonly + labels. |
| Microsoft | `openid`, `email`, `offline_access`, `Mail.ReadWrite`, `Mail.Send` | Send, read replies, move warm-up mail out of Junk, mark read and flagged. Delegated; no admin consent in most tenants. |

`gmail.modify` is a Google **restricted** scope. It works now for the OAuth client's test users (up to 100). Before any other customer can connect Gmail, the Google Cloud project needs restricted-scope verification, which includes a **CASA security assessment** by an approved assessor (Tier 2 for most apps), renewed every year. Microsoft has no equivalent for delegated Mail.* permissions; publisher verification is recommended. Mailboxes connected before this change (gmail.send + gmail.metadata, Mail.Send + Mail.ReadBasic) keep sending; the app asks them to sign in again for the Unibox and warm-up.

## Warm-up (behind `outreach_warmup_enabled`, off)

Staff switch it in Admin › Outreach engine. While off nothing runs and owners can't opt in. When on: each owner opts in per mailbox after reading the plain wording (kept with who and when); the network is opted-in mailboxes of every workspace plus staff's warm-up seeds; it starts at about 2 a day and ramps by 2 a day (1 on the slow ramp) to the target (40 by default), with a daily wobble and a 25% cut after any spam placement; it never pairs two mailboxes on the same domain, prefers other workspaces and other providers, and keeps each mailbox's daily cap. Emails are short and ordinary with no links; the recipient marks them read, sometimes important, moves them out of spam and replies to about a third. Warm-up mail is recognised by the Message-ID climbOS minted (no marker header) and never reaches the Unibox. While a mailbox is warming up, campaigns may send only a little from it.

## Deliverability services and their terms

- **DNS checks** (SPF, DKIM for Google's and Microsoft's default selectors, DMARC, MX, the tracking CNAME): Node's `dns`, daily and on demand, explained in plain words.
- **Blocklists:** only lists whose own terms allow a commercial service to query them may be switched on; staff manage the list. Read 2026-11-30: Spamhaus's public mirrors are free only for non-commercial use (https://www.spamhaus.org/blocklists/dnsbl-fair-use-policy/), so Spamhaus ships as its Data Query Service (`{key}.zen.dq.spamhaus.net`, `{key}.dbl.dq.spamhaus.net`), off, with the key in Admin › API keys (provider `spamhaus_dqs`, a paid subscription for commercial use). Other lists (Barracuda, SpamCop, PSBL, SURBL, URIBL, Mailspike, Abusix, UCEPROTECT) were not added: their terms pages couldn't be read on 2026-11-30, and several (SURBL, URIBL, Abusix) are known to need a subscription for commercial use. Staff can add a list with its terms link once checked. Only domain lists are checked, because Google and Microsoft send from shared servers.
- **DMARC aggregate reports:** a TypeScript reader (`packages/outreach/src/dmarc.ts`) instead of running parsedmarc as a private Fly app. The aggregate schema is flat and stable, reports are small, and this saves a service to run and patch. Reports go to a staff mailbox (a seed with purpose `dmarc`); the worker unpacks gzip or zip attachments, refuses DTDs and entities, and files totals under each workspace that sends from the domain.
- **Inbox placement tests:** a copy from the mailbox to each active placement seed (Gmail, Outlook, Yahoo; Yahoo over IMAP with an app password, staff only), found by Message-ID; after 30 minutes a copy that hasn't arrived counts as missing. Three tests a day per mailbox.
- **Open and click tracking:** off by default. Opens need an HTML part with a pixel; clicks go through signed links (`/t/c/<token>`) that only redirect to the exact link that was in the email.

## Moving from the OpenOutSend bridge

Batches made before `20261130260000` keep `engine = 'legacy'` and finish on the code that started them (`openoutreach_sync`, now choosing the mailbox each batch was approved for), with their approval hashes unchanged. Every new batch, including those Make it happen playbooks create with `create_outreach_batch`, is `engine = 'v2'` and goes through the new engine. Managed sending (the bridge and pool) is untouched and stays off. When no legacy batch is left sending, `openoutreach_sync` can be reduced to managed sending only.

## Needs a real mailbox to verify

Everything above is tested with fake Gmail and Graph clients. These need real accounts: the OAuth consent screens and the granted scope strings; Gmail's `messages.send` keeping our Message-ID and threading by `threadId`; Graph `sendMail` with MIME and finding the copy in Sent Items by `internetMessageId`; Graph message delta with the `receivedDateTime` filter on the first call; Gmail history after a long gap (404 reset); real DSNs from Gmail and Exchange; moving mail out of Spam/Junk; Yahoo IMAP folder names (`Bulk`); RFC 8058 one-click unsubscribe from Gmail's and Outlook's own buttons; and the Spamhaus DQS answers.
