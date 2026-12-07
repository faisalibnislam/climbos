# First-party website intent

What visitors do on the team's own websites, with their consent, as buying intent (intelligence step 3, `docs/intelligence-plan.md`). The owner's rule: a visitor is tied to a **person** only when they identify themselves, by sending a form with their email or by arriving from a tracked climbOS email link. No fingerprinting, no third-party cookies, no stored IP addresses.

The one exception, decided by the owner on 2026-12-07 (`docs/gaps-2026-12.md` answer 15): **companies visiting your site**, company level only, with consent, per site and off by default. See "Companies visiting your site" below.

## How it fits together

1. **Admin › Websites** (Mac app, Owner and Admins): add a site (domains, consent mode, strict mode, page rules, retention), copy its snippet into the site's `<head>`. Every change is in the audit log (`site.registered`, `site.updated`, `site.removed`, `site.bands_changed`).
2. **The script** (`climbos-site.js`, 4.5 KB, under 3 KB gzipped, no dependencies) runs on the site and, after consent, sends events to the relay.
3. **The relay** (`apps/relay`, `sync.climbos.app`) accepts events only for registered site keys and only from the site's own domains, and queues them per site (one Durable Object per site key) for at most 30 days.
4. **The sending Mac** pulls each site's queue every 5 minutes (cron task `site_events_pull`, only on the Mac holding the team's sending lease), folds the events in and acknowledges them; the relay deletes what was acknowledged. The rows reach the team's other Macs through sync.
5. **Signals**: identified visitors' days become engagement signals with source `site` ("Your website"). They feed step 1's intent score, bands and trends like any other evidence. Unidentified visitors stay numbers in the daily stats.

Code: `supabase/migrations/20261203100000_site_intent.sql`, `packages/leads/src/site/` (page kinds, signals and bands, event folding, snippet), `apps/relay/src/site.ts` and `site-script.ts`, `apps/worker/src/tasks/site-intent.ts` (ingestion), `apps/mac/src/engine/site/` (relay client, cron tasks, `/__climbos/sites/*`), `apps/web/src/app/admin/websites/`, `apps/web/src/app/app/[slug]/leads/intent/website-activity.tsx`.

## The script

**Hosting: served by the relay**, at `https://sync.climbos.app/site/<site key>.js`, with that site's settings (consent mode, strict mode, banner text, privacy link) written into it. Chosen over `updates.climbos.app` (a static bucket) because a settings change in Admin › Websites reaches every site within 5 minutes (`cache-control: max-age=300`) without anyone re-pasting the snippet, and events already go to the relay, so a site's Content Security Policy needs one host.

The snippet (Admin › Websites shows it with the site's key):

```html
<script>window.climbos=window.climbos||{q:[],consent:function(v){this.q.push(v)}}</script>
<script async src="https://sync.climbos.app/site/cs_0123456789abcdef0123456789abcdef.js"></script>
```

The first line lets a consent tool call `climbos.consent(true)` before the script has loaded. A site with a Content Security Policy needs `https://sync.climbos.app` in `script-src` and `connect-src`.

### Consent

| Setting | Before consent | Consent from |
|---|---|---|
| Banner (default) | climbOS's own banner: Accept and Decline, equally prominent, the site's text and privacy link if set | The banner |
| My site already has a consent tool | No banner | The site's tool calls `climbos.consent(true)` (and `climbos.consent(false)` to withdraw) |

| Strict mode | Before consent |
|---|---|
| On (default) | Nothing at all: nothing stored, nothing sent, not even a page view. |
| Off | One anonymous page view per page (path and referring site only: no id, no click id, nothing stored). It only ever adds to the site's daily counts. |

**Do Not Track** (`navigator.doNotTrack = "1"`) and **Global Privacy Control** (`navigator.globalPrivacyControl`) switch the script off completely: no banner, nothing sent or stored, `climbos.consent(true)` ignored.

What the script keeps in the browser (localStorage, first-party, only on the site's own domain):

- `climbos:c` = `1` after consent, `0` after a refusal (so the banner doesn't come back). Nothing else is stored after a refusal.
- `climbos:id`: a random 20-character id, created at consent and deleted when consent is withdrawn.

### What it sends, after consent

| Event | Fields | When |
|---|---|---|
| Page view | path (no query or fragment), the referring site's host (not the full address), the climbOS click id once | Each page, and each navigation in a single-page app |
| Time on page | path, visible milliseconds (at most 30 minutes) | When the page is hidden or left |
| Form | path, the email from the form's email field (or a field named email), the form's name | A form with an email is sent; forms marked `data-climbos-ignore` are skipped |
| Call to action | path, the button's `data-climbos-cta` label | A click on an element with `data-climbos-cta` |

Never sent: other form fields (names, messages, passwords), the full URL or query string, page titles, the user agent, screen size or any other fingerprinting input, cookies. The relay adds the receive time and, if Cloudflare knows it, the two-letter country (`cf.country`); it never stores or logs an IP address.

`climbos.identify(email, formName)` sends a form event for forms that live in another tool (an embedded booking or form widget), once the visitor has consented. `climbos.cta(label)` records a call to action from code.

The click id: outreach emails with click tracking on add `climbos_cid=<id>` to links that go to the team's own site domains (`packages/outreach/src/tracking.ts`). The id is derived from the email's Message-ID (`site_click_id()` in SQL gives the same value), so nothing new is stored. The script removes it from the address bar at once, keeps it in memory, and sends it only after consent. A forwarded email identifies whoever clicks as the original recipient; that is the same limit as click tracking itself.

Where the tracked link itself is answered (checked 2026-12-01): the `/t/c/<token>` redirect and the `/t/o/<token>` open pixel are routes of the web app (`apps/web/src/app/t/`), because the recipient opens them from their own mail, on their own device. The Mac app can't answer them: its local server listens on 127.0.0.1 only, and the outreach engine on the Mac adds no tracking at all, since tracking (`trackingOf` in `apps/worker/src/outreach/deps.ts`) needs a public https `APP_URL` (or `OUTREACH_TRACKING_BASE`), and the Mac's `APP_URL` is its local address. For the same reason the Mac holds campaign sends until unsubscribe links have a public address. So the redirect stays on a public host, and moving it is part of giving the Mac app's outreach a public address: the cloud relay (`sync.climbos.app`) could answer `/t/c/` and `/u/` by checking the signed token with a per-team key and queueing the click for the sending Mac to pull, as it does with website events. Not built.

## Identification and signals

- **Form**: the email is matched to a person in Leads (same workspace, case-insensitive). If there is none and "Add people from forms" is on (default), they are added as a person (source `website_form`, permission to email `none`: consent to analytics is not consent to marketing), with their company when exactly one company in Leads has the email's domain (free mailboxes never match). With the switch off, the visitor keeps the email and is linked when that person is added later.
- **Daily limit on people from forms** (1.1.02, migration `20261207101000_site_form_cap.sql`): each site adds at most `form_contacts_daily_max` new people a day (UTC), 50 by default, 1 to 1,000, set in Admin › Websites under "Add people from forms" ("Add at most … people a day"; Owner and Admins, `set_site_form_cap()`, audited). The relay takes events only from the site's own origins, but a script can fake the Origin header, and without a limit it could add up to 1,200 people a minute. Past the limit, the visitor keeps the email and is linked when that person is added another way (as with the switch off); people already in Leads are still linked. Ingestion counts the day on the site row (`form_contacts_day`, `form_contacts_added`, `form_contacts_held`) while it holds that row, logs a warning when it holds people back, and Admin › Websites says how many it held back today.
- **Click id**: the outreach email's recipient.
- Once identified, the visitor's earlier visits (within retention) attach to that person and so to their company, and their whole history becomes signals.

Signals are engagement signals (`kind = 'engagement'`, `source = 'site'`, verification `verified`), one per visitor, day and signal (`dedupe_key = site:<site>:<visitor>:<day>:<signal>`); more visits the same day update that day's signal. Strength follows the band (Very High 1.0, High 0.8, Medium 0.6, Low 0.4, Very Low 0.2). Admin › Websites › Signal strength moves a signal to another band or turns it off per workspace (`intent_settings.site_bands`, Owner and Admins); recorded signals take the new strength on the next round.

| Signal | Default band | Means |
|---|---|---|
| Asked for a demo | Very High | A form with an email on a demo page |
| Asked for a quote or contact | Very High | A form with an email on a contact or quote page |
| Filled in a form | High | A form with an email elsewhere |
| Looked at your pricing | High | Pricing or plans |
| Read a comparison page | High | Comparison, "vs" and alternatives pages |
| Looked at integrations | High | Integrations, apps, partners |
| Opened your demo page | High | Demo or trial page, without sending the form |
| Came back to evaluate | High | Visits on 3 or more days within 14 days |
| Returned after a month or more away | Medium | A visit after 30+ days with none |
| Read case studies | Medium | Customer stories |
| Read your docs | Medium | Docs, help, guides |
| Looked at webinars or events | Medium | Webinar and event pages |
| Looked at security | Medium | Security, trust, compliance |
| Opened your contact page | Medium | Contact page, without sending the form |
| Clicked a call to action | Medium | A tagged button |
| Looked at product pages | Low | Product and feature pages, when nothing stronger happened that day |
| Read your content | Low | Other pages, when nothing stronger happened that day |
| One visit to your website | Very Low | One page view and no other visit |

Careers pages never make a signal: job seekers aren't buyers.

**Page kinds** come from the address by default (`DEFAULT_PAGE_PATTERNS` in `packages/leads/src/site/pages.ts`: `/pricing`, `/plans`, `/demo`, `/book-a-demo`, `/contact`, `/get-a-quote`, `/compare`, `…-vs-…`, `/integrations`, `/security`, `/customers`, `/case-studies`, `/docs`, `/webinars`, `/careers`, `/features` and so on, matched per path segment). A site's own page rules (a path prefix and a kind, longest prefix wins) come first.

## The relay's site endpoints

| Endpoint | Who | What |
|---|---|---|
| `GET /site/<key>.js` | Browsers | The script with the site's settings; 404 for an unknown key |
| `POST /v1/sites/<key>/collect` | Browsers | Events (`text/plain` JSON via `sendBeacon`, so no preflight); 204, or 403 (origin, consent), 400, 413, 429, 503 |
| `POST /v1/sites/<key>/register` | The team's Macs | Domains and consent settings. The first registration records the team token's hash; only that token works afterwards |
| `POST /v1/sites/<key>/pull` | The team's Macs | Up to 1,000 events in order, with `more` |
| `POST /v1/sites/<key>/ack` | The team's Macs | Deletes events up to an id |
| `POST /v1/sites/<key>/status` | The team's Macs | Registered, queued, last event time, accepted and refused counts, the last refused origin's host |
| `POST /v1/sites/<key>/remove` | The team's Macs | Deletes the queue and stops taking events |

Limits: 16 KB and 20 events per request, 1,200 events a minute per site, 60 a minute per visitor, 200,000 waiting events per site, 30 days' wait. The Origin check stops other sites' visitors' browsers from sending events for your key; it can't stop a script that fakes the header, so the rate limits bound what such a script can add, and events only ever become signals for people who identified themselves.

## On the Mac

- Raw rows (`site_visitors`, `site_page_views`, `site_actions`) are kept for the site's retention (30 to 365 days, default 90) and pruned daily (`site_prune`, `prune_site_data()`). Visitors linked to a person stay while that person exists, so their next visit links. Daily stats (`site_daily_stats`, counts only) are kept 400 days. Signals stay as evidence.
- **Deleting or erasing a person** deletes their visitor rows, page views and actions, including visitors that only matched by email, and (as before) their signals.
- **An erased person stays erased.** A form with their email (one still waiting at the relay, or a later one) neither adds them back to Leads nor keeps the email on the visitor; erasure keeps only a hash of the email to know them.
- Removing a site takes it off the relay on the next round, then deletes its rows.
- Each pulled batch is one transaction and moves the site's `pulled_upto` with it, so a batch pulled twice (an acknowledgement lost) is folded in once. Aggregation is incremental: only the visitors and days a batch touched are recomputed.
- Admin › Websites polls the status every 3 s only while the window is visible (`useVisiblePoll`); looking at a new or changed site registers it straight away. "Check now" pulls at once on the sending Mac and only registers on the others (two Macs pulling one queue would race).
- In the experimental window runtime (`CLIMBOS_RUNTIME=window`) the Node engine answers `/__climbos/sites/status` and `/check` itself (`apps/mac/src/engine/site/window-api.ts`): it holds the relay client and the website tasks, and reads the window's sending lease fresh for each call. Every other endpoint still goes to the background window.

## Companies visiting your site

Owner decision 2026-12-07: turn a website visit into the visiting **company**, never a person, and only with consent. Off by default per site; an Owner or Admin turns it on in Admin › Websites ("Show companies that visit", `set_site_reveal()`, audited as `site.reveal_changed`).

**Where it happens: on the relay, while the request is in flight** (`apps/relay/src/reveal.ts`). Only the relay ever sees a visitor's address. For a collect request that carries a visitor id (the script sends one only after analytics consent; Do Not Track and Global Privacy Control switch the script off entirely, so nothing is sent), from the site's own origin, with reveal on:

1. Cloudflare's own AS organisation for the request (free) is checked first: plain ISPs, mobile carriers, hosting and cloud providers and VPNs are dropped without any lookup.
2. The address's range (/24 for IPv4, /48 for IPv6) is looked up under a salted SHA-256 in the site's cache (30 days for a company, 7 for "no company", 1 hour after a failure). The salt is random per site and deleted when reveal is turned off or the site is removed; the range itself is never stored.
3. Otherwise one lookup with the provider (Worker secrets `REVEAL_PROVIDER`, `ipapi_is` by default or `ipregistry`, and `REVEAL_API_KEY`; without a key nothing is looked up and Admin › Websites says so). The provider gets the address and nothing else.
4. The answer is filtered again: VPN, proxy, Tor, hosting, mobile, crawler and private flags, provider types `isp`/`hosting`, and a list of network-operator names and domains. Only a company with a real domain is kept.
5. Only `{ d: domain, n: name, k: business | education | government | banking }` goes on that visitor's events. The address is dropped when the request ends: never written to storage, never logged (Worker invocation logs are off in `wrangler.jsonc`), never sent to the Mac.

**Free first, paid only on demand within the team's cap (G1):** up to "Free lookups a day" per site (default 500; ipapi.is gives 1,000 a day free with a key) are free. Past that, a lookup happens only when an Owner or Admin turned on "Pay for more lookups" for the site. Each paid lookup first reserves its price (`REVEAL_PAID_USD`, default the provider's list price: $0.0001 for ipapi.is credits, $0.0005 for Ipregistry) from the team's monthly cap in the team budget ledger (`apps/relay/src/budget.ts`, provider `ip_reveal`, the same ledger the Macs' paid finders use), in the team's own Durable Object, which first checks that the site's token is the team's; it settles after an answer and releases after a failure. The cap is the platform setting `ip_reveal_monthly_cap_usd` (Admin › Data sources › Monthly caps, default $5), sent with the site's registration (with when it was set; the newest wins). No reservation, no lookup. Admin › Websites shows today's companies found, free and paid lookups used, lookups not made because a limit was reached, and the team's spend this month, in amber from 80% of the cap.

**On the Mac** (`site_events.rs` `store_visiting_companies`, migration `20261229000000_site_visiting_companies.sql`): only while the site has reveal on, events with a company and a visitor id are folded into `site_companies` (one row per workspace and domain: name, kind, first and last visit, the lead company once added) and `site_company_pages` (page views and visible seconds per site, company, day and page). Neither table has a visitor id, a person or an address. Dropped again here: webmail and internet providers' domains (`is_mail_host_domain`: the Directory's duplicate rules, `packages/leads/src/clean/mail-hosts.ts`) and the site's own domains (the team's own visits). The summary is pruned with the site's retention (`prune_site_data()`), and companies with no visit left that nobody added go too.

**In Leads › Intent:** "Companies visiting your website" (`site_visiting_companies()`, last 30 days, strongest first: demo, contact and pricing pages before blog posts), each with "Why suggested: 7 page views on 3 days: /pricing (pricing, 4 views), …", **Add company to leads** (`add_site_company_to_leads()`: the lead company with source `website_visit`, or the one already in Leads with that domain; never a mail or internet provider's domain) and Hide (`dismiss_site_company()`). Editors and Owners act; viewers read.

Privacy policy line for sites with it on (Admin › Websites says so too): "With your consent, we match the network you visit from to the company that owns it (for example, your employer's office network). We keep only the company's name and which pages were visited, never your IP address."

## Privacy policy wording the team can paste

> **Website analytics.** When you agree, our website remembers your visits with a random identifier stored in your browser (not a cookie shared with anyone else). We record which pages you view, for how long, buttons you click that we have marked, and, if you send us a form, the email address you give, so we can link your visits to you. If you arrived from an email we sent you, we link your visits to that email's recipient. We do not record your IP address, other form fields or details of your device, and we do not share this information with other companies. Our analytics service, climbOS, processes the visits for us; they are held for up to 30 days in transit and then on our own systems for [90] days, after which we keep only daily totals and a short note of your interest on your record (for example, "looked at our pricing on 3 March"). You can withdraw consent at any time [link or instructions], and we honour Do Not Track and Global Privacy Control signals. To have your visit history deleted, contact [email].

Fill in the brackets, and add your legal basis if your policy lists one per purpose (consent).

## Deploying the relay

Not deployed yet. The owner deploys; it needs `wrangler login` with the Cloudflare account that serves `sync.climbos.app`.

1. Check the bundle: `pnpm --filter @climbos/relay exec wrangler deploy --dry-run --outdir /tmp/climbos-relay` (bindings `TEAMS` and `SITES`).
   For companies visiting your site: `wrangler secret put REVEAL_API_KEY` (an ipapi.is key; optional `REVEAL_PROVIDER=ipregistry` and `REVEAL_PAID_USD`). Without the key no company is looked up.
2. Deploy: `pnpm --filter @climbos/relay deploy`. The `v2` migration in `wrangler.jsonc` creates the `SiteQueue` Durable Object class; the sync relay (`TeamLog`) is unchanged.
3. Check: `curl https://sync.climbos.app/health` → `{"ok":true}`; `curl -i https://sync.climbos.app/site/cs_00000000000000000000000000000000.js` → 404 "this site isn't registered".
4. In the Mac app: Admin › Websites › add a site. Its status turns to "Waiting for the first event" once registered. Paste the snippet, open the site, accept the banner: "We received an event … s ago".
5. Roll back with `wrangler rollback` if needed. A Durable Object class can't be removed by a rollback; to drop `SiteQueue` later, deploy with a migration that lists it under `deleted_classes`.

Local: `pnpm --filter @climbos/relay dev` runs the relay on :8787; point the engine at it with `CLIMBOS_RELAY_URL=http://127.0.0.1:8787`. Admin › Websites then shows a snippet for the local relay.
