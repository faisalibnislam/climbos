# Outreach engine

Cold email from the mailboxes a team connects itself (Gmail / Google Workspace and Microsoft 365 / Outlook, one click, as many as they like) and, beside them, climbOS's own sending mailboxes (managed sending, on since 2026-12-01: see "Managed sending" below). Built 2026-11-30 on branch `feat/outreach`; managed sending finished on `outreach/managed`.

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
- **Blocklists (owner's decision 2026-12-07, G27):** free public lists only, no Spamhaus (its public mirrors are non-commercial only, https://www.spamhaus.org/blocklists/dnsbl-fair-use-policy/, and the paid Data Query Service was declined; the `spamhaus_dqs` key option is gone from Admin › API keys). Shipped by migration `20261228900000`, terms read 2026-12-07: NordSpam DBL (`dbl.nordspam.com`, domains) and NordSpam (`bl.nordspam.com`, IPs), "free of charge for both commercial and non-commercial purposes", contact them above 10,000 queries a day; SpamCop (`bl.spamcop.net`, IPs), no stated limit, asks for donations. Both answer 127.0.0.2 when listed. PSBL and UCEPROTECT level 1 are free but ship off (PSBL's return code and UCEPROTECT's licence page unconfirmed). Not used: Barracuda (resolver registration), SORBS (closed), SURBL, URIBL and Abusix (commercial feeds or keys). Domain lists check each sending domain and its tracking host; IP lists check a mailbox's own mail server where climbOS knows it (a managed mailbox's SMTP host), since Google and Microsoft send from shared servers. A listed mail server counts only against the mailboxes that use it.
- **DMARC aggregate reports:** a TypeScript reader (`packages/outreach/src/dmarc.ts`) instead of running parsedmarc as a private Fly app. The aggregate schema is flat and stable, reports are small, and this saves a service to run and patch. Reports go to a staff mailbox (a seed with purpose `dmarc`); the worker unpacks gzip or zip attachments, refuses DTDs and entities, and files totals under each workspace that sends from the domain.
- **Inbox placement tests:** a copy from the mailbox to each active placement seed (Gmail, Outlook, Yahoo; Yahoo over IMAP with an app password, staff only), found by Message-ID; after 30 minutes a copy that hasn't arrived counts as missing. Three tests a day per mailbox.
- **Open and click tracking:** off by default. Opens need an HTML part with a pixel; clicks go through signed links (`/t/c/<token>`) that only redirect to the exact link that was in the email.

## Moving from the OpenOutSend bridge

Batches made before `20261130260000` keep `engine = 'legacy'` and finish on the code that started them (`openoutreach_sync`, now choosing the mailbox each batch was approved for), with their approval hashes unchanged. Every new batch, including those Make it happen playbooks create with `create_outreach_batch`, is `engine = 'v2'` and goes through the new engine. The OpenOutreach bridge (`infra/openoutreach`, Python on Fly) is no longer how managed sending works: the Mac app never sets one up, and the pool goes through the engine (below). `openoutreach_sync` only finishes legacy batches and can be removed when none is left.

## Managed sending

climbOS's own sending mailboxes, which a workspace adds beside its own Gmail or Outlook. The owner switched it off on 2026-11-29 pending a legal review and back on on 2026-12-01 (review done and approved). Migration `20261206100000_outreach_managed_on.sql`; engine side in `apps/worker/src/outreach/` (`managed.ts`, `imap.ts`, `deps.ts`), Mac side in `apps/mac/src/engine/outreach-links.ts`, relay side in `apps/relay/src/unsubscribe.ts`; tests in `tests/outreach_managed.test.ts`, `apps/worker/src/outreach/imap.test.ts`, `apps/relay/src/unsubscribe.test.ts`, `apps/mac/src/engine/outreach-links.test.ts`, `apps/web/src/app/admin/outreach/checklist.test.ts`.

### What it was, and what was missing (mapped 2026-12-01)

| Part | Before | Now |
|---|---|---|
| Provider / pool | `outreach_pool_mailboxes` (app passwords sealed with `CONNECTIONS_KEY`) handed to the OpenOutreach bridge, a Python service on Fly that sent and read mail. Never deployed; Python is out for the Mac app. | Pool mailboxes go through the outreach engine. An Owner adds a free pool mailbox to a workspace (Outreach › Mailboxes, `use_managed_mailboxes`): it becomes an `outreach_mailboxes` row with `source = 'managed'` and `pool_mailbox_id`, sent over SMTP and read over IMAP (`imap.ts`, nodemailer's SMTPConnection and imapflow). One workspace at a time; removing it returns it to the pool. |
| Domains, mailboxes | Staff entered mailboxes; nothing checked them except the bridge's SMTP login. | Admin › Managed sending lists them with who uses each; **Check now** (`outreach_managed_check`, also daily) signs in to SMTP and IMAP and checks SPF, DKIM, DMARC and MX per domain, never sending anything. Google Workspace by default; Microsoft 365 when the SMTP host is Office 365's. |
| Warm-up | Stages 1-5 (5, 10, 20, 30, 40 a day) applied by the bridge. | Same stages in the engine: a pool mailbox's cap is the smaller of the staff cap and its stage's; `outreach_health` moves a clean mailbox up a stage after a week with real volume (`warmupDecision`). The engine's own warm-up network (`outreach_warmup_enabled`, off by default) can include managed mailboxes like any other. |
| Seed mailboxes | `outreach_seed_mailboxes` for warm-up partners, placement tests and DMARC. | Unchanged; placement tests work from managed mailboxes because they open through the same client. |
| Deliverability checks | Per workspace domain only. | Managed domains are checked by the pool check and, once lent, by the workspace's own domain checks too; the health score and its automatic pause apply as for any mailbox. |
| Bounces, complaints | Bounces from DSNs; "complaints" only as angry replies. | Plus feedback-loop reports (RFC 5965, `message/feedback-report`): stored as `kind = 'complaint'`, the person opted out and suppressed, the owners told, and counted in the health score. Pool mailboxes pause at 8% hard bounces, 5% opt-outs or 3 complaints in a week; mailbox health pauses as before. |
| Unsubscribe, suppression | Footer and one-click unsubscribe in every email; workspace and platform suppression lists, checked when people are added and before follow-ups. | Also checked right before every first email. An opt-out, unsubscribe, hard bounce or complaint on a managed mailbox also goes on the platform-wide list, so no workspace emails that person through the pool again. A workspace's own do-not-contact list stays its own. |
| Unsubscribe links in the Mac app | Links pointed at `APP_URL`, which in the Mac app is a local address, so the engine held **all** cold sending there. | Links point at the team's relay (`https://sync.climbos.app/o/<team tag>/u/<token>`). The relay shows the confirmation page, accepts one-click POSTs and queues well-formed tokens (no address, no IP). The Mac holding the sending lease pulls them every 5 minutes (`outreach_unsubscribes_pull`), checks each signature with the team's unsubscribe secret, applies it as the web app's link does, and acknowledges. Click and open tracking stay off in the Mac app unless `OUTREACH_TRACKING_BASE` names a tracking host. |
| Footer | Sender name and postal address from the business profile. | Unchanged; sending waits for a postal address. |
| Limits, throttling | Mailbox daily limit and gaps, campaign limit, provider ceiling. | Plus the pool cap and a per-domain limit: `outreach_domain_daily_max` (150 cold emails a day per sending domain across all its mailboxes and workspaces; free-mail domains excluded). |
| Reply detection, inbox | Bridge returned the first 500 characters of a reply. | Full engine: replies by Message-ID, In-Reply-To and References into the Unibox, labels, drafted answers sent only on a click. |
| Approval, audit | Every batch needs the owner's approval; approvals in the audit log. | Unchanged, and every email that leaves (or might have: `unknown`) adds `outreach.email_sent` / `outreach.email_unconfirmed` to the audit log with mailbox, channel (`managed`, `gmail`, `outlook`), campaign, approval and who queued a reply. Lending a pool mailbox is audited too. |
| How it runs on the Mac | Cron runs only on the Mac holding the team's sending lease; the cloud device takes the lease when the sending Mac is off. | The same: sending, reading and the unsubscribe pull are cron work, so they follow the lease. Unsubscribes never wait for a Mac (the relay is always on). **The cloud device is built but not deployed** (`docs/cloud-engine.md`: the headless Rust engine on Fly.io): until it is, nothing sends while every Mac is off; mail then goes out when the sending Mac is back. |

### Owner's checklist

Admin › Managed sending shows the same list with what's done and what's missing. Everything outside climbOS is the Owner's; climbOS never creates accounts, buys domains or sets DNS.

1. **Sending domains.** Buy one or more domains just for sending (never climbos.app or your main domain), for example `getacme.com`. A few mailboxes per domain.
2. **Mailboxes.** Create Google Workspace (or Microsoft 365) mailboxes on them, with real names. Google: Business Starter or above. Microsoft 365: SMTP AUTH has to be allowed for the mailbox, and Microsoft is turning basic-auth SMTP off by default from December 2026 (`docs/inbox-providers.md`), so prefer Google Workspace.
3. **App passwords.** Turn on 2-Step Verification for each Google mailbox and create an app password (Google Account › Security › App passwords). Enter it in Admin › Managed sending › Add a sending mailbox; it is sealed with the team key straight away and never shown again.
4. **DNS for each domain** (at the registrar): MX for Google Workspace; SPF `v=spf1 include:_spf.google.com ~all` (or `include:spf.protection.outlook.com`); DKIM from the Google Admin console (selector `google`) or Microsoft 365 (`selector1`, `selector2`); DMARC, starting with `v=DMARC1; p=none; rua=mailto:<a DMARC seed mailbox>`. Press **Check now**: each record shows passing or not.
5. **Cloud relay.** The Macs must be in a team that uses the climbOS cloud relay (`https://sync.climbos.app`, the default) so unsubscribe links work while every Mac is off. The relay needs its new routes deployed (`pnpm --filter @climbos/relay deploy`, Owner's Cloudflare login).
6. **Cloud sending device** (optional, recommended): deploy the cloud device (`docs/cloud-engine.md`) so sending continues when the sending Mac is off.
7. **Postal address** in Business profile for every workspace that uses climbOS mailboxes (every email shows it).
8. **Recommended:** a Reacher key (Admin › API keys) so addresses are checked before first emails; seed mailboxes in Admin › Outreach engine for placement tests and DMARC reports.

Then a workspace Owner opens Outreach › Mailboxes and clicks **Add a climbOS mailbox**. Campaigns pin it at approval like any other mailbox; nothing is sent until a person approves the campaign.

### Not verified against real services

Tested with in-memory SMTP and IMAP servers and a real SMTP exchange on 127.0.0.1; no real email was sent. Needs real accounts to confirm: Google Workspace SMTP/IMAP with an app password, Microsoft 365 SMTP AUTH, Gmail's `[Gmail]/Spam` and Microsoft's `Junk Email` folder names, real feedback-loop reports (Yahoo CFL, Microsoft JMRP; Gmail sends none to individual senders), the relay's unsubscribe routes on Cloudflare, and Gmail's and Outlook's one-click unsubscribe buttons calling the relay.

## Needs a real mailbox to verify

Everything above is tested with fake Gmail and Graph clients. These need real accounts: the OAuth consent screens and the granted scope strings; Gmail's `messages.send` keeping our Message-ID and threading by `threadId`; Graph `sendMail` with MIME and finding the copy in Sent Items by `internetMessageId`; Graph message delta with the `receivedDateTime` filter on the first call; Gmail history after a long gap (404 reset); real DSNs from Gmail and Exchange; moving mail out of Spam/Junk; Yahoo IMAP folder names (`Bulk`); RFC 8058 one-click unsubscribe from Gmail's and Outlook's own buttons; and real answers from NordSpam and SpamCop through the Mac's own resolver.
