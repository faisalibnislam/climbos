# Cold-email inbox providers for climbOS-managed sending

Research for a cheaper sending option: climbOS buys sending domains and provisions
cold-email inboxes for customers through an inbox provider, so customers never touch
DNS. Self-hosted mail servers are out (IP reputation, host acceptable-use rules).
Nothing here is decided; the owner's legal review must approve climbOS buying
infrastructure for customers.

Checked **2026-11-30** unless a line says otherwise. Sources are the vendors' own
pages, docs and terms where possible. Most "comparison" and "review" articles in this
market are written by competing vendors (Salesforge/Mailforge, Puzzle Inbox, LiteMail,
SendKit, Prospeo, Mission Inbox, Woodpecker, Saleshandy); they are marked **[vendor-written]**
where used.

## Short answer

- **Integrate first with InboxKit**, second with **Zapmail**. Both have a real public
  REST API that covers the whole flow (buy domain, create Google Workspace or
  Microsoft 365 mailboxes, DNS, credentials, webhooks), both can authorise climbOS's
  own OAuth app inside each tenant, and both cost about $2.50–3.50 per inbox.
- **Neither one's standard terms allow reselling.** Both licence the service for the
  buyer's "internal business operations". climbOS needs a signed platform/reseller
  agreement with a DPA before selling inboxes to customers.
- **The bigger legal question is Google and Microsoft themselves.** Google's Workspace
  Acceptable Use Policy forbids "unsolicited mass email" and reselling end-user accounts
  "as added into a commercial product offered to third parties". Microsoft's AUP forbids
  spam, and Exchange Online's limits page tells bulk commercial senders to use a
  third-party provider. Every $3 cold-email inbox lives with that risk; legal review has
  to accept it knowingly.
- **Expected cost, inbox plus domain:** about **$2.85–3.65 per Google or Microsoft inbox
  per month** at 3 inboxes per .com domain (details in the recommendation).

## Comparison table

Prices are list prices per inbox per month, USD. "API" means a documented public API, not
just a sequencer export. "Resale" is what the provider's own terms or pages say.

| Provider | Inbox type | Price per inbox | Domains | Public API (buy domain / create inbox / DNS / credentials) | Reseller or white-label | Notes |
|---|---|---|---|---|---|---|
| **InboxKit** | Google Workspace, Microsoft 365, "Azure" tenants | $3.00 monthly, $2.70 quarterly, $2.50 annual; Azure $30 per tenant (up to 100 mailboxes); no minimum | Sold via API (price not published) or bring your own | Yes / yes / yes (nameservers, DMARC, forwarding) / yes (password, TOTP, app password); workspaces, webhooks, client-ID trust for Google and Microsoft | No reseller terms; partner page is a directory listing and affiliates. ToS: internal use only | Enrich Labs L.L.C-FZ, Dubai; UAE law |
| **Zapmail** | Google Workspace, Microsoft 365 | $3.90→$2.50 (10/30/100 plans; quarterly and yearly cheaper) | $12–15/yr (.com, .net, .org, .biz, .info, .live, .co) | Yes (payment link or wallet) / yes / yes (full DNS record CRUD) / yes (export, custom OAuth, client-ID trust, 2FA codes) | ToS: internal use only. Footer links to coldmailreseller.com, a white-label API service (relationship unconfirmed) | Outbox Labs Inc., Delaware; public DPA with EU hosting and SCCs; API listed as Pro-only on pricing page, conflicting line says every plan |
| **Cheap Inboxes** | Google Workspace (Business Starter), Microsoft "Azure" | $3.50→$2.80 by volume; Azure $25 per 20 inboxes incl. domain | From $2.50/yr; .com $9.99 | Yes, one checkout call does domain + inboxes + DNS; 70+ endpoints, MCP; credentials via webhook | Not mentioned | No legal entity named in terms; Wisconsin law; no DPA found; no refund on Google suspensions |
| **ScaledMail** | Google, Outlook, own SMTP | Google $3.50; Outlook $50 per domain (25 inboxes); SMTP $3.75 per domain (4 inboxes) | Included / registration via API | Yes: buy domains, orders, mailboxes, change requests, webhooks; scoped tokens; **sub-workspaces billed to a parent** (built for agencies) | Not described | Terms not read in this pass |
| **Inboxlogy** | Google Workspace, Microsoft 365 | $3.50→$2.60 by volume (third-party figures) | Not checked | API claimed on white-label page; no public docs found | **Yes: white-label at $2.20, down to $1.80 with volume**; branded dashboard, multi-tenant, clients own tenants | Inboxlogy Marketing Management FZCO, Dubai; claims "dedicated IPs" for Google/Microsoft mailboxes, which isn't how Workspace sending works |
| **LiteMail** | Google Workspace (Microsoft named, unclear per plan) | $37/10 → $849/300 (≈$3.70→$2.83) | $15/yr | API on Pro/Scale only; domain purchase "coming soon" | Not mentioned | Entity not stated; no refunds |
| **Premium Inboxes** | Google, Microsoft | $3.50 / $3.00 / $2.80 by volume, min 1 | Bring your own ("we don't sell them") | API pages exist; nothing documented publicly | Not mentioned | Managed $7,500/mo tier |
| **Primeforge** (Salesforge) | Google Workspace, Microsoft 365 | $4.50 per slot, min 10 slots | $14/yr .com | Yes (behind Salesforge dashboard); OAuth only, no SMTP/IMAP | Salesforge ToS bars giving services to your own customers | Salesforge OÜ, Estonia |
| **Mailforge** (Salesforge) | Own shared infrastructure | $3 per slot (annual), min 10 slots | $14/yr .com | Yes (Mailforge API) | As above | Not Google/Microsoft |
| **Infraforge** (Salesforge) | Own dedicated servers | $4 per slot, min 10; dedicated IP $99/mo | $14/yr .com | Yes | **Yes: white-label programme, 20% revenue share** | Not Google/Microsoft |
| **Maildoso** | Own SMTP; Google Workspace | SMTP $2.99→$0.65; Google $3.50→$2.50; min 30 | $15/yr, registered to Maildoso | Yes for SMTP plans (domains, accounts, sequencer export, MCP); not listed for Google plans | Affiliate only | BacklinkSwappers, Inc. d/b/a Maildoso, San Francisco; 15 emails/day cap on SMTP |
| **Mailreef** | Own dedicated server + IP | $240–249/mo + $0.001 per send | 1-click purchase | "Developer API access" | Agency plans, no white-label | Not Google/Microsoft |
| **Inframail** | Own "Microsoft-backed" infrastructure, dedicated IPs | Flat $147/mo (1 IP) or $387/mo (3 IPs), unlimited inboxes | Buy in app or BYO ($5 one-time) | On those plans; no public docs found | Not mentioned | Inframail LLC, New York; AUP allows cold email with standards; DPA page exists |
| **Mission Inbox** | Own dedicated-IP infrastructure; Google mailboxes as an add-on | Credits ($1 each) + $1 per 1,000 sends; $50–199/mo | Aged domains by credit | External API docs | Affiliate only | Usage-billed, not per inbox |

## Provider notes

### InboxKit (recommended first)

- **Pricing** ([pricing](https://www.inboxkit.com/pricing)): Google Workspace and Microsoft 365 at
  the same price: $3.00 monthly, $2.70 quarterly, $2.50 annual, flat at every volume. No base
  fee, plan or minimum; each mailbox renews from a prepaid wallet on its own date. Azure
  tenants $30/month for up to 100 mailboxes. Pre-warmed mailboxes $6–9. NET-30 invoicing
  offered to agencies and enterprises.
- **API** ([docs](https://docs.inboxkit.com/), [index](https://docs.inboxkit.com/llms.txt)):
  base `https://api.inboxkit.com/v1`, bearer key. This is the most complete fit for climbOS:
  - `POST /v1/api/orders` registers domains, creates their mailboxes and sets forwarding in one call.
  - Domains: availability, register, connect by nameservers, DMARC, catch-all, forwarding,
    renewals, WHOIS privacy, move between workspaces, "domain rotation" to a replacement domain.
  - Mailboxes: buy, list, status, cancel/uncancel, signatures, profile photo, change password,
    `show-credentials` (returns password, TOTP secret and app password), failure reason,
    Microsoft/Azure reactivation.
  - **Workspaces** (create, invite, per-workspace webhook): one per climbOS customer.
  - **Client ID requests** (`/v1/api/mailboxes/client-id-request/initiate`): for Google, marks
    climbOS's OAuth client ID as a trusted app in Google Admin, or registers it for domain-wide
    delegation with listed scopes; for Microsoft, grants tenant-wide admin consent to climbOS's
    Entra app for scopes such as `Mail.Send` or `SMTP.Send`. This is what lets climbOS connect
    over Gmail API and Microsoft Graph without each customer clicking through consent.
  - Webhooks for mailbox, domain and consent status. Rate limits: 5,000 req/min general,
    10/min bulk provisioning, 50/min domain search.
- **Terms** ([ToS](https://www.inboxkit.com/terms-of-service)): licence is "non-exclusive,
  non-transferable" for "internal business operations" (§5.1), so reselling needs a separate
  agreement. §9.2 prohibits "unsolicited bulk emails" and expects opted-in or interested
  recipients, which is stricter than what cold B2B outreach is. Not responsible for account
  suspensions after purchase (§8). Domains non-refundable; free transfer out after the
  registrar's 60-day lock. Claims GDPR compliance; **no public DPA or data location**. Contracting
  entity Enrich Labs L.L.C-FZ, Dubai; UAE law, Dubai courts.
- **Partner programme** ([partners](https://www.inboxkit.com/partners/become-a-partner)): an
  agency directory application plus affiliates. No reseller or white-label terms published.
- **Reputation**: G2 4.9 from 38 reviews (thin, praises support). No Trustpilot page found.
  Parent Enrich Labs says it was founded June 2024, bootstrapped, $18M ARR
  ([press release](https://www.zawya.com/en/press-release/companies-news/enrich-labs-challenges-venture-capital-playbook-after-reaching-18m-arr-without-raising-funding-458885),
  self-reported). **Conflict to manage:** the same group runs sendkit.ai (an outbound sequencer,
  i.e. a climbOS competitor that also publishes rival-provider pricing pages) and enrich.so
  (contact data). The agreement must bar use of climbOS customer data by affiliates.
- **Connection**: OAuth (via client-ID trust), app passwords, or export to 24+ sequencers.

### Zapmail (recommended second)

- **Pricing** ([pricing](https://zapmail.ai/pricing)): Google Workspace Starter 10 for $39,
  Growth 30 for $99, Pro 100 for $299 monthly; quarterly ~10% off, yearly two months free
  (Pro yearly $2.50/inbox). Extras $2.50–3.50. Above 100 by quote. Pre-warmed from $6/inbox.
  Domains about $12/yr for .com, $15/yr on pre-warmed plans. The page says Google's first-year
  discount ends after 12 months and mailboxes move to "Google's standard rate" from month 13:
  budget for a price rise. Microsoft pricing not shown on the page.
- **API** ([docs](https://docs.zapmail.ai/), [index](https://docs.zapmail.ai/llms.txt)): base
  `https://api.zapmail.ai/api/v3`, `x-auth-zapmail` key, `x-workspace-key` for workspaces;
  5 req/s, 200/min. Covers domain search, AI suggestions, buy (1–20 per call; returns an invoice
  link, paid from wallet if `useWallet`), connect by nameservers, **full DNS record
  add/update/delete and DNS checks**, renewals, tags, provisioning Google and Microsoft mailboxes,
  2FA codes, sequencer export or CSV export, `add-google-client-id` (trusts an OAuth client in
  the tenant's Google Admin) and `mailboxes/custom-oauth` (runs OAuth links you supply per
  mailbox). Also an MCP server. **API gating is unclear:** the plan table shows API on Pro only,
  while another block says "API, webhooks and MCP" are free on every plan.
- **Terms** ([T&C](https://zapmail.ai/Terms-&-Conditions), [DPA](https://zapmail.ai/dpa)):
  licence "non-transferable, non-sublicensable" for internal operations; may not "sell" the
  services (§21). Bans spam and unlawful unsolicited bulk mail; requires a lawful basis per
  recipient, bans bought or scraped lists without one, and requires keeping consent records
  three years (§17, §19). Provider suspensions are not refunded (§7.4, §11.4). Assets may be
  deleted on termination (§24.4). Entity Outbox Labs Inc., Delaware.
  **DPA** is the best in this group: processor terms, EU hosting (AWS Frankfurt, Hetzner, OVH
  backups), EU SCCs plus UK addendum, 48-hour breach notice, named sub-processors, and it states
  Google and Microsoft are the customer's own providers, not Zapmail sub-processors.
- **Reseller route**: Zapmail's footer links to [coldmailreseller.com](https://coldmailreseller.com/),
  a white-label service (branded dashboard, REST API, webhooks, Google and Microsoft mailboxes).
  The page doesn't name Zapmail; ask whether it is theirs and what the base cost is.
- **Reputation**: Trustpilot ~71 reviews. Complaints found: mailboxes suspended over a weekend
  after a failed card charge, and difficulty releasing a Workspace to manage directly with
  Google ([Trustpilot](https://www.trustpilot.com/review/zapmail.ai)). G2 4.3 from 6. Status
  incidents for delayed Google mailbox creation ([isdown](https://isdown.app/status/zapmail/incidents/553965-google-mailbox-creation-temporarily-delayed)).

### Cheap Inboxes

- [Site](https://cheapinboxes.com/), [developers](https://cheapinboxes.com/developers),
  [terms](https://cheapinboxes.com/terms). Google Workspace "Official Business Starter with Admin
  Access", $3.50 (1–99) down to $2.80 (1,000+). Azure: $25/month for up to 20 inboxes on one
  domain, domain included. Domains from $2.50/yr, .com $9.99.
- API: `POST https://api.cheapinboxes.com/v1/orders/checkout` registers domains, creates
  mailboxes and sets DNS, DKIM, DMARC and forwarding in one call; Cloudflare-API DNS connection;
  `mailbox.credentials_ready` webhook; MCP. Says it connects by OAuth with auto-reconnect.
- Terms are thin: no entity or address, Wisconsin law, no resale clause, no DPA, no refunds for
  Google suspensions or blacklisting. Trustpilot ~21–25 reviews, mostly positive about support.
  A **[vendor-written]** Puzzle Inbox review claims 5–10% monthly suspensions on its shared
  setup. Good API, too little corporate substance for a platform agreement today.

### ScaledMail

- [Site](https://scaledmail.com/), [pricing](https://scaledmail.com/pricing),
  [API index](https://docs.scaledmail.com/llms.txt). Google $3.50/inbox (2–3 per domain, 25
  emails/day), Outlook $50 per domain for 25 inboxes, SMTP $3.75 per domain for 4 inboxes;
  reporting add-ons. API v2: scoped tokens, **sub-workspaces billed to a main workspace**
  ("how agencies..."), domain availability and purchase (1–30 per call), orders on new or own
  domains, pre-warmed inventory, change requests, placement reports, webhooks. A strong
  multi-tenant design; terms, DPA and company details weren't checked in this pass. Worth a
  sales call as the backup to Zapmail.

### Inboxlogy

- [White-label](https://inboxlogy.com/whitelabel). The only Google/Microsoft provider with a
  published white-label offer: from $2.20 per mailbox, as low as $1.80 under a volume agreement;
  branded dashboard on your subdomain, "multi-tenant workspace isolation", API for provisioning,
  no minimum, monthly billing, and "clients own their mailboxes and can move billing directly to
  Google or Microsoft". Inboxlogy Marketing Management FZCO, Dubai; claims operation since 2012.
- Cautions: no public API docs found; claims "dedicated US and EU IPs" for Google and Microsoft
  mailboxes, but Workspace and Exchange Online send from the providers' own IP pools, so treat
  that as marketing until explained. A **[vendor-written]** guide (tomba.io) mentions slow,
  manual provisioning. Retail tiers ($3.50→$2.60) come from third-party pages only.

### LiteMail

- [Site](https://litemail.ai/), [API](https://docs.litemail.ai/). Plans $37/10, $97/30,
  $297/100, $849/300 inboxes; domains $15/yr; API only on Pro and Scale. API covers workspaces,
  mailboxes, exports, DNS and domain connect; **domain purchase is "coming soon"**; the docs even
  say "Link a domain with Zapmail service", which suggests a shared or white-labelled backend.
  No entity named, no refunds. Not a candidate.

### Premium Inboxes

- [Site](https://premiuminboxes.com/). Google or Microsoft at $3.50 (1–249), $3.00 (250–1,249),
  $2.80 (1,250+), 4-week billing; customers bring their own domains. API and "API reference"
  pages exist but expose no documentation publicly. A done-for-you service with an intake form;
  no white-label. Not a candidate for automated provisioning.

### Salesforge family: Mailforge, Infraforge, Primeforge

- [Mailforge pricing](https://mailforge.ai/pricing): own shared-IP infrastructure, $3 per slot
  (annual) or $75/month for 25, minimum 10 slots; .com $14/yr; masking $2/domain/month.
- [Infraforge pricing](https://www.infraforge.ai/pricing): own dedicated servers, $4 per slot
  (quarterly), minimum 10; dedicated IP $99/month; API included.
  [White-label](https://www.infraforge.ai/whitelabel): resellers set their own prices, 20% revenue
  share for up to 3 years; no wholesale rates published.
- [Primeforge pricing](https://www.primeforge.ai/pricing): Google Workspace and Microsoft 365 at
  $4.50 per slot, minimum 10; API included; mailboxes connect by OAuth only
  ([help](https://help.salesforge.ai/en/articles/10333646-primeforge-api-explained)).
- [Salesforge terms](https://www.salesforge.ai/legal/terms) §3.1 bars assigning services "to
  your own customers, even for free"; indirect subscribers must use sub-accounts under specific
  terms. Entity Salesforge OÜ (Estonia); a DPA exists at /legal/dpa (not read).
- Mailforge and Infraforge are not Google or Microsoft mailboxes; they are the vendor's own
  servers. That brings back the IP-reputation problem the owner ruled out for self-hosting,
  only outsourced. Primeforge is the right product of the three but is the most expensive and
  has no reseller path.

### Maildoso

- [Pricing](https://maildoso.ai/pricing), [API](https://maildoso.ai/resources/api),
  [terms](https://maildoso.ai/resources/terms-of-service). Own SMTP mailboxes $2.99 (30) down to
  $0.65 (1,000) after a 50% first month; Google Workspace $3.50 (30) to $2.50 (1,000); Microsoft
  not offered. API and MCP (`/v1/user/domains`, `/v1/user/accounts`, `/v1/sequencers/export`)
  listed for SMTP plans only. Domains $15/yr, registered to Maildoso, transferable on request.
  Terms cap sending at 15/day per mailbox and require 14-day warm-up; the licence clause is
  boilerplate "personal, non-commercial". BacklinkSwappers, Inc. d/b/a Maildoso, San Francisco.
  Trustpilot ~3.5–3.8; G2 mixes praise with slow-support complaints.

### Mailreef, Inframail, Mission Inbox (own infrastructure)

- [Mailreef](https://mailreef.com/pricing): dedicated server and IP per account, $240/month
  (12-month) or $249 (monthly) plus $0.001 per send; API, 1-click domains and mailboxes.
- [Inframail](https://inframail.io/): flat $147/month (1 dedicated IP) or $387/month (3 IPs) with
  unlimited inboxes, "built on Microsoft's cloud". [AUP](https://inframail.io/aup) allows
  unsolicited mail that meets its mailing standards; DPA page exists. Inframail LLC, New York.
- [Mission Inbox](https://www.missioninbox.com/pricing): credit and per-send billing on dedicated
  IPs; Google mailboxes as a premium add-on.
- All three are SMTP infrastructure that climbOS would connect by SMTP/IMAP. They avoid
  Google/Microsoft tenant policies but reintroduce IP-reputation work. Keep them as a later
  "volume tier" option, not the first integration.

### Other names seen

Hypertide (Google $3.30 flat, Microsoft Entra domains $25 per 25 inboxes, per a
**[vendor-written]** LiteMail review), Puzzle Inbox, m365inboxes, Inboxing, Instantly and
Smartlead "done-for-you" accounts (sequencer competitors). None looked stronger than the
shortlist for a platform integration.

## How inboxes connect to climbOS

| Path | Google Workspace inboxes | Microsoft 365 inboxes |
|---|---|---|
| **OAuth via the tenant admin** (best) | Provider marks climbOS's Google OAuth client as trusted in each tenant, or adds domain-wide delegation with listed scopes (InboxKit client-ID request, Zapmail `add-google-client-id`). climbOS then uses the Gmail API. | Provider grants tenant-wide admin consent to climbOS's Entra app (InboxKit supports `Mail.Send`, `SMTP.Send`, and application roles). climbOS uses Microsoft Graph. |
| **App password + SMTP/IMAP** (works today with OpenOutSend) | Available from InboxKit's credentials endpoint. Depends on Google keeping app passwords. | Basic-auth SMTP AUTH turns **off by default from December 2026**, final removal date due in the second half of 2027 ([Exchange team](https://techcommunity.microsoft.com/blog/exchange/updated-exchange-online-smtp-auth-basic-authentication-deprecation-timeline/4489835)). Don't build on it. |
| **SMTP/IMAP with provider passwords** | n/a | n/a; only for own-infrastructure providers (Mailreef, Inframail, Maildoso SMTP). |

Open question for Google: whether an admin-trusted or domain-wide-delegated climbOS client
still needs restricted-scope verification and a CASA assessment for reading replies
(`gmail.readonly`/`gmail.modify` are restricted; `gmail.send` is sensitive,
[Google FAQ](https://support.google.com/cloud/answer/13463817)). Google's public answer wasn't
found; ask Google or test before relying on it. App passwords over SMTP/IMAP avoid the
question for Google inboxes, which is why OpenOutSend's current design still works.

## Domain registrars

Live prices for one year, checked 2026-11-30 (Vercel via the Vercel API; Porkbun via its public
`pricing/get` endpoint).

| TLD | Vercel buy / renew | Porkbun buy / renew | Email reputation |
|---|---|---|---|
| .com | $6.99 / $12.03 | $11.81 / $11.81 | Best default |
| .net | $9.99 / $13.50 | $12.52 / $12.52 | Good |
| .org | $9.99 / $10.99 | $7.98 / $11.84 | Good, reads non-commercial |
| .us | $7.99 / $8.55 | $4.43 / $7.00 | Fine for US senders |
| .co | $2.99 / $24.80 | $2.37 / $31.20 | Fine, but renewal trap |
| .info | $5.99 / $22.00 | $3.60 / $22.14 | Weaker, heavily abused historically |
| .xyz | $1.49 / $13.00 | $1.29 / $14.21 | Avoid |
| .top | not checked | $1.63 / $4.63 | Avoid |

- **.com wholesale rose on 1 November 2026** from $10.26 to $10.97, plus the $0.20 ICANN fee,
  so at-cost .com is now about $11.17 ([Domain Name Wire](https://domainnamewire.com/2026/08/27/verisign-announces-net-price-increase/)).
  Vercel's $6.99 first year is below cost, so it is a promotion; plan on ~$12 renewals.
- **TLDs to avoid for sending**: .top, .xyz, .click, .online, .site, .shop, .icu, .buzz, and
  .cn (Spamhaus's [Apr–Sep 2025 domain update](https://www.spamhaus.org/resource-hub/domain-reputation/domain-reputation-update-april-september-2025/)
  shows .top and .xyz among the fastest-growing TLDs while abuse rose 48%; its Jan–Jun 2026
  botnet update, seen only in search summaries, puts .cn at #3 most abused).
  Spamhaus counts .com highest by raw volume, but that is a size effect; receivers still trust
  .com most. Use .com first, then .net, .org, .co, .us.
- **Vercel Domains** ([Registrar API](https://vercel.com/docs/domains/registrar-api)): GA API with
  search (up to 200 names), single and bulk buy (`POST /v1/registrar/domains/buy`), contact
  schema per TLD, auto-renew, and DNS records API. climbOS already uses Vercel. Put sending
  domains in a **separate Vercel team** so a reputation or abuse problem on a sending domain
  can't touch the production project. Vercel's acceptable-use rules for cold-email domains
  weren't checked.
- **Cloudflare Registrar** ([beta API](https://blog.cloudflare.com/registrar-api-beta/),
  April 2026): at-cost, `domain-search`, `domain-check`, `registrations`; curated TLD list only;
  uses the account's default contact and card; non-refundable. Renewals, transfers and contact
  updates are on the roadmap, and a "registrar-as-a-service" for platforms is in development.
  DNS records are managed by the normal Cloudflare DNS API. Cheapest at scale; still beta.
- **Porkbun** ([API](https://porkbun.com/api/json/v3/documentation)): `POST /domain/create/{domain}`
  paid from account credit, max $100 per API registration, verified email and phone required;
  `checkDomain` up to 25 names per call; public price list.
- **Namecheap** ([API FAQ](https://www.namecheap.com/support/knowledgebase/article.aspx/9739/63/api-faq/)):
  production API needs 20+ domains, a $50+ balance, or $50 spent in two years; **IPv4 allow-list
  only** (the Fly.io worker would need a static egress IP); 50 calls/min, 700/hour, 8,000/day.
  Workable but the most friction.

**Who registers the domain.** Simplest: let the inbox provider buy it (one API call, DNS done).
Cleaner for ownership: climbOS registers it (Vercel or Cloudflare), names the customer as
registrant or keeps it in a climbOS account per the legal review, then points nameservers to the
provider (InboxKit, Zapmail and LiteMail all connect domains by nameserver delegation; Cheap
Inboxes can also use a Cloudflare API token). The second option means domains survive a switch
of inbox provider.

## Google Workspace reseller and Microsoft CSP

### Google Workspace reseller

- Enrolment goes through [Google Partner Advantage](https://knowledge.workspace.google.com/reseller/getting-started/apply-to-be-a-google-partner?hl=en);
  Google publishes no minimum seats, revenue bar or margin. The thresholds are in a Program
  Guide that partners see after enrolling.
- The [reseller agreement](https://workspace.google.com/terms/reseller/mca_na/) requires that
  each customer is notified of and **accepts the Google TOS directly** before first login, that
  every resale has an enforceable customer agreement, and that the partner doesn't resell to
  other resellers. The partner may use Workspace internally only while it keeps at least one
  real customer. Resold customers can't be on Nonprofit or legacy free G Suite editions.
- List price for Business Starter is **$7/user/month on an annual plan, $8.40 flexible**
  ([Google](https://support.google.com/a/answer/15400543)). Providers sell at $2.50–3.50, less
  than half. Reseller blogs claim 30–65% partner discounts **[vendor-written, unsourced]**;
  Zapmail's month-13 note points to first-year promotional pricing instead.
- **Verdict:** a small company can apply, but the margin is unknown, every customer becomes a
  Google customer bound by an AUP that bans "unsolicited mass email", and Google can end a
  partner that resells into cold email. Not worth pursuing before climbOS has volume; revisit
  once inboxes are a proven line.

### Microsoft CSP

- **Indirect reseller** is open to small companies
  ([Microsoft Learn](https://learn.microsoft.com/en-us/partner-center/enroll/enroll-as-indirect-reseller)):
  an active Microsoft AI Cloud Partner Program account with an authorised legal-entity location,
  customer support contact details, acceptance of the Microsoft Partner Agreement, and a
  relationship with a distributor (Pax8, TD Synnex, Ingram Micro and others). Since October 2025,
  an indirect reseller whose CSP tenant bills under **$1,000 in trailing 12 months** is
  deauthorised ([requirement](https://learn.microsoft.com/en-us/partner-center/new-indirect-reseller-requirement));
  new resellers get 12 months first.
- **Direct bill** needs $1M trailing-12-month CSP revenue and 12 months as an indirect reseller.
- Margins are set by the distributor and aren't public. Exchange Online and Microsoft 365 seat
  prices weren't re-checked in this pass.
- **Verdict:** CSP indirect is the one realistic "sell real seats ourselves" path. It still
  leaves Microsoft's anti-spam AUP and tenant sending caps in force, and climbOS would carry
  tenant administration and support. A later option, not a launch option.

## Google and Microsoft policy on cold email from cheap tenants

- **Google Workspace AUP** ([policy](https://workspace.google.com/terms/use_policy/)): no using
  the services "to generate, distribute, publish or facilitate unsolicited mass email,
  promotions, advertisements, or other solicitations", and no reselling end-user accounts "as
  added into a commercial product offered to third parties".
- **Panel-account crackdown, late 2025**: several vendors report that from about October 2025
  Google permanently suspended Workspaces built on Education, Nonprofit and legacy free G Suite
  licences that "panels" resold for cold email, with no appeal through the reseller, and that
  notices were still going out in March 2026 ([Mission Inbox](https://www.missioninbox.com/blog/how-to-check-if-your-google-mailboxes-are-panel-accounts),
  [Primeforge](https://www.primeforge.ai/blog/google-edu-mailbox-crackdown), both
  **[vendor-written]**). No official Google announcement was found. The practical test: can the
  customer sign in at admin.google.com, is there a commercial SKU (Business Starter) and a
  billing record, and is the price plausible.
- **Gmail bulk-sender rules**: SPF, DKIM, DMARC, one-click unsubscribe for bulk senders, spam
  rate under 0.3%; vendors report harder enforcement from November 2025 with 5xx rejections for
  non-compliant mail **[vendor-written]**.
- **Microsoft** ([Exchange Online limits](https://learn.microsoft.com/en-us/office365/servicedescriptions/exchange-online-service-description/exchange-online-limits)):
  10,000 recipients per mailbox per day; a tenant-wide external recipient limit that scales with
  licence count and blocks the whole tenant when hit; 100 external recipients per day from
  `onmicrosoft.com` addresses; and the statement that customers who need "legitimate bulk
  commercial email ... should use third-party providers". The planned 2,000-external-recipient
  per-mailbox limit was **cancelled on 6 January 2026**
  ([Exchange team](https://techcommunity.microsoft.com/blog/exchange/exchange-online-canceling-the-mailbox-external-recipient-rate-limit/4483498)).
  The [product terms AUP](https://www.microsoft.com/licensing/terms/product/ForOnlineServices/all)
  bars using online services "to spam".
- **"Azure tenant" offers** (InboxKit $30 per 100 mailboxes, Cheap Inboxes $25 per 20) put many
  mailboxes on one vendor-run tenant. They are the cheapest per inbox and, per
  **[vendor-written]** Mission Inbox, the Microsoft equivalent of panel risk. Don't offer them at
  launch.

## Risks

1. **Platform enforcement.** Google or Microsoft can suspend tenants without notice, and
   enforcement comes in waves that hit a whole provider. All providers refuse refunds for
   provider-side suspensions (InboxKit §8, Zapmail §7.4, Cheap Inboxes). climbOS customers will
   blame climbOS.
2. **Licence provenance.** Prices far under Google's $7 list may mean promo, discounted or
   non-commercial licences. Get the SKU and reseller of record in writing.
3. **Contract breach by default.** InboxKit's and Zapmail's standard terms licence internal use
   only; Salesforge's bar serving your own customers. Reselling without a signed agreement
   breaches them and gives the provider grounds to cut every climbOS customer at once.
4. **Google AUP conflict.** Bundling Workspace accounts into climbOS conflicts with Google's
   resale clause unless the customer is the Workspace customer of record through an authorised
   reseller. Cold outreach itself sits uneasily with the "unsolicited mass email" ban.
5. **One provider, every customer.** A provider outage, ban wave or business failure takes
   down sending for all managed customers. Keep the provider behind an adapter, keep "bring
   your own mailbox", and line up a second provider.
6. **Cross-customer contamination.** One abusive climbOS customer could get climbOS's provider
   account suspended. Require per-customer workspaces and that enforcement acts on a workspace,
   not the whole account.
7. **Data protection.** InboxKit (UAE) and Cheap Inboxes publish no DPA; only Zapmail has a
   solid public DPA with EU hosting and SCCs. Provider staff can see mailbox credentials and
   possibly mail content.
8. **Authentication churn.** Microsoft basic SMTP AUTH is going away; Google could restrict app
   passwords further. Plan OAuth (Gmail API, Graph) through tenant-admin trust from the start.
9. **Prepaid, non-refundable money.** Wallets, non-refundable domains, Zapmail's month-13 price
   rise, renewal traps on cheap TLDs (.co renews at ~$25–31).
10. **Conflicts of interest.** InboxKit's parent also runs a sequencer and a contact-data
    business. Several "reviews" are written by competitors.
11. **Thin independent evidence.** Review counts are small (G2 6–38, Trustpilot 15–71), and no
    independent deliverability benchmark was found.

## Recommendation

**Integrate with InboxKit first, Zapmail second, both behind one `InboxProvider` adapter in the
outreach engine.** Keep "connect your own Gmail or Microsoft mailbox" as the default and offer
managed inboxes as a paid add-on once legal review signs off.

Why InboxKit: the most complete API for a platform (one-call order of domains and mailboxes,
workspaces per customer, credential retrieval, webhooks, domain rotation and reactivation), no
minimum or plan, wallet billing per mailbox, the same price for Google and Microsoft, and an
endpoint that trusts climbOS's own OAuth client in each Google tenant and grants admin consent to
climbOS's Entra app in each Microsoft tenant. That last part lets the engine use Gmail API and
Graph, which it already supports, instead of app passwords.

Why Zapmail as second: an equally broad API with direct DNS control and its own client-ID and
custom-OAuth flows, a US entity, an EU-hosted DPA with SCCs, and strict compliance terms that
match climbOS's own rules (lawful basis, consent records, complaint thresholds). Its possible
white-label arm (coldmailreseller.com) is worth asking about. Weaker on price at low volume and
on API plan gating.

Watch list: ScaledMail (sub-workspace model built for agencies) and Inboxlogy (only published
white-label with customer-owned tenants, but unproven claims).

**Agreement to ask for** (from each of the two, before any customer goes live):

- A signed platform or reseller agreement that expressly allows climbOS to provision and manage
  inboxes for its own customers, replacing the internal-use licence.
- One provider workspace per climbOS customer, with enforcement scoped to that workspace.
- Each domain on its own tenant on a commercial SKU (Google Workspace Business Starter,
  Exchange Online or Microsoft 365 Business), never Education, Nonprofit or legacy licences;
  the reseller of record named; and how the end customer accepts Google's or Microsoft's terms.
- Domain registrant and tenant ownership stated; free transfer of domains and tenants on exit.
- A DPA with sub-processor list, data location and SCCs; no use of climbOS customer data by the
  provider or its affiliates.
- Suspension webhooks, a replacement or credit policy, notice before policy-driven changes, and
  a named escalation contact.
- Volume pricing with a 12-month price lock, and API rate limits sized for many workspaces.

**Expected cost per inbox per month, including the domain** (3 inboxes per .com domain, domain
~$12/yr ≈ $0.33 per inbox per month):

| Option | Inbox | + domain | Total |
|---|---|---|---|
| InboxKit Google or Microsoft, monthly | $3.00 | $0.33 | **$3.33** |
| InboxKit, annual | $2.50 | $0.33 | **$2.83** |
| Zapmail Growth (30), monthly | $3.30 | $0.33 | **$3.63** |
| Zapmail Pro (100), yearly | $2.50 | $0.33 | **$2.83** (before the month-13 rise) |
| Inboxlogy white-label (quoted) | $2.20 → $1.80 | $0.33 | **$2.13–2.53** |
| Azure-tenant offers (not recommended) | $0.30–1.25 | incl. or small | **<$1.50** |

A typical customer with 30 inboxes on 10 domains would cost climbOS about $85–110 a month.

## Questions for the shortlisted providers' sales teams

1. Will you sign a reseller or platform agreement that lets climbOS provision inboxes for its
   own customers? What wholesale price applies at 500, 2,000 and 10,000 inboxes?
2. Which Google Workspace and Microsoft SKU is each mailbox on? Who is the reseller of record,
   and in whose name is each tenant? Can you show the billing record?
3. Do you have a white-label or reseller product (for Zapmail: is coldmailreseller.com yours)?
4. Can each climbOS customer have its own workspace, API-scoped so one customer's abuse or
   suspension can't affect the others?
5. How did the late-2025 Google enforcement affect your customers? What share of mailboxes were
   suspended in the last 12 months, and what do you do when it happens?
6. Will your client-ID trust and admin-consent endpoints work for climbOS's Google OAuth client
   and Entra app, and does Google treat admin-trusted apps as exempt from restricted-scope
   verification in your experience?
7. Do you store or can your staff read mailbox content? Where is data hosted? Will you sign a
   DPA with SCCs (InboxKit: you publish none today)?
8. Who owns the domains and tenants, and can we transfer both out for free if we leave?
9. Is API access available on every plan or only on higher tiers (Zapmail's page says both)?
10. What happens to price after the first 12 months, and can it be locked?
11. What daily sending limits and warm-up rules do you enforce, and do your rules on cold email
    (InboxKit §9.2 "unsolicited bulk emails") allow low-volume B2B outreach on a legitimate-
    interest basis, with opt-out, as climbOS runs it?
12. (InboxKit) Will you contractually bar Enrich Labs affiliates, including sendkit.ai and
    enrich.so, from using climbOS customer data or contacts?
