# climbOS as a growth platform: the plan

Written December 20, 2026. Licences, prices and limits were read that day from each project's own pages. Sources are linked where a decision rests on them. Nothing here is built yet.

## Recommendation

Build one customer record inside climbOS and keep it on Convex. Bring in your own Livoform, Meetrao and Involets, which already run on Convex. Use open-source libraries for the hard parts of the screens, and separate open-source services only where a job is too big for Convex.

I would not run Twenty, Mautic, Unomi, Activepieces and Chatwoot side by side with a shared skin. ChatGPT is right about one product and one customer record, and right to drop ERP. But each of those apps keeps its own contacts, users and permissions, so most of the work would go into keeping copies in step. Several also rule themselves out:

| Suggested | Problem | Use instead |
| --- | --- | --- |
| Twenty | The best open CRM, but one install allows [5 workspaces](https://docs.twenty.com/developers/self-host/capabilities/setup) without a paid key. climbOS needs one per customer team | Our own CRM, with TanStack Table. Ask Twenty for a price first (see Decisions) |
| Mautic, ERPNext, Frappe | Frappe and ERPNext need one site per customer. I found no multi-customer mode for Mautic either | Our own segments and campaigns |
| Dittofeed | The closest fit for journeys, but multi-tenancy and white label are in a closed edition | Our own automation, drawn with React Flow |
| Activepieces | Embedding it starts at [$36,000 a year](https://www.activepieces.com/pricing) | The same |
| n8n, NocoDB, RudderStack, Tracardi, Invoice Ninja | Their licences restrict selling a hosted product built on them | Not used |
| Cal.com | [Closed its source in April 2026](https://cal.com/blog/cal-diy-open-source-to-closed-source) | Meetrao |
| Formbricks | Contacts, segments and hiding its name need a paid key | Livoform |
| PostHog | Self-hosting is [officially unsupported](https://posthog.com/docs/self-host) and wants 16 GB | Our own events, then ClickHouse |
| Grist, Baserow | Good products, but a second database and login | CRM tables with custom fields |

## The open-source foundation

| Part | Licence | What it does for us |
| --- | --- | --- |
| [TanStack Table](https://github.com/TanStack/table) | MIT | Contact, company and deal tables, with saved views |
| [React Email](https://github.com/resend/react-email) and its editor | MIT | The email designer and emails that look right everywhere |
| [React Flow](https://github.com/xyflow/xyflow) | MIT | The canvas for automations |
| [GrapesJS](https://github.com/GrapesJS/grapesjs) | BSD-3 | The landing page builder, later |
| [Atomic CRM](https://github.com/marmelab/atomic-crm) | MIT | A CRM whose pipeline code we may read and reuse, with credit |
| [ClickHouse](https://github.com/ClickHouse/ClickHouse) | Apache-2.0 | Website and product events, once there are many |
| [Chatwoot](https://github.com/chatwoot/chatwoot) | MIT, apart from its `enterprise` folder | The support inbox, later, as a separate service |

One rule keeps climbOS yours: never copy code from an AGPL or GPL project into this repository. Running such a project unchanged and calling it over its API is usually fine. Check every licence again at each upgrade. Cal.com, NocoDB and HyperFormula all tightened theirs this year.

## Your own apps

I only read their files; I didn't run them.

| App | State | How it joins |
| --- | --- | --- |
| Livoform (forms) | The most complete: live, about 157,000 lines, 1,268 unit tests recorded | Connect it through its existing API and sign-in. It is too big to merge first |
| Meetrao (scheduling) | Live, about 82,000 lines. The new Google Calendar work sits on a branch and waits for Google's approval | Share its booking code. The easiest to merge |
| Involets (invoices) | Live, but an older interface and only two test files | Reuse its invoice data and PDF code, and rebuild the screens |

## Convex or Cloudflare

Stay on Convex. These are estimates with a year of events kept, and could be off by a factor of two. Vercel, Fly and email cost the same either way and are left out.

| | 10 teams, 50,000 contacts, 1M events a month | 200 teams, 2M contacts, 50M events a month |
| --- | --- | --- |
| Convex only | about $25 | about $435 |
| Cloudflare with its D1 database | $5 to $15 | about $830 |
| Cloudflare with Durable Objects | not worked out | $335 or more, with some charges not counted |
| Convex for records, ClickHouse for events | about $38 | about $330 |

Cloudflare saves about $10 to $20 a month while we're small. In return we would rewrite the data model, every function, live updates, sign-in, schedules, file storage and the tests, here and in your three apps. Those apps alone hold about 73,000 lines of Convex code.

Convex does have a weak spot: it can't scan a large contact list on the fly. One transaction reads [at most 32,000 rows or 16 MB](https://docs.convex.dev/production/state/limits). That's why events and large segments move to ClickHouse when they outgrow it. Cloudflare stays for DNS, files and receiving events.

## What climbOS does that HubSpot doesn't start from

climbOS already visits a website, finds what puts people off and follows each problem until it's gone. Everything new should feed that loop:

1. **Notice.** A test or the numbers show a problem, such as fewer sign-ups from phones.
2. **Explain.** climbOS looks at the visits, the forms, the campaigns and the deals behind it.
3. **Propose.** It suggests a fix, a segment, an email or a landing page, with the reason.
4. **Approve.** A person sees exactly what will be sent or changed, to whom, and what it costs. Nothing goes out without a yes.
5. **Do and measure.** climbOS carries it out and reports what changed.

## Build order

Each stage is useful by itself and ships before the next one starts. New tools sit in the switcher at the top, like Email verification. I haven't put dates on these, because stage 1 will show how fast it really goes.

1. **CRM.** People, companies, deals, notes and tasks. Custom fields, saved views, pipeline board, import with duplicate checks, full history on each record. Consent and "do not email" are stored from the first day.
   *Done when:* you can import your own contacts and run your sales from it for two weeks.
2. **Forms and meetings.** Livoform answers and Meetrao bookings land on the right person. The email checker cleans addresses on the way in.
   *Done when:* a form on a live page creates a contact and a booked meeting shows in their history.
3. **Segments and email.** Segments from any field or action, an email designer, test sends, one-click unsubscribe, a page where people choose what they get, and results per campaign.
   *Done when:* a real campaign to people who agreed to it arrives, and one who unsubscribes is never emailed again.
4. **Automation.** When this happens, wait, check, then act. Every run shows what it did and why.
   *Done when:* a form starts a three-step follow-up that stops as soon as the person replies.
5. **Website events and reports.** Our own small script, with consent, and dashboards that join visits, campaigns and deals. This is when ClickHouse arrives if we need it.
6. **Growth agent.** The five steps above, working across all of it.
7. **Later.** Support inbox, landing pages, quotes and invoices, social posts. ERP stays an integration.

## Sending email properly

- Gmail and Yahoo expect SPF, DKIM, DMARC, one-click unsubscribe and few complaints from [bulk senders](https://support.google.com/a/answer/81126). Each team sends from its own verified domain.
- US law needs a postal address and a working opt-out, for business addresses too. The EU generally needs consent first.
- Resend [doesn't allow](https://resend.com/legal/acceptable-use) cold email or bought lists. This tool is for people who agreed to hear from you.
- For customer campaigns I'd use Amazon SES, about [$10 for 100,000 emails](https://aws.amazon.com/ses/pricing/) against $35 at Resend. It can also keep each customer's reputation apart. Resend keeps sending climbOS's own mail.

## Risks

- **Size.** This is several products. If stage 1 isn't good enough to use every day, the later stages won't save it.
- **Building our own CRM.** Twenty has years of work in custom objects, permissions and mailbox sync. Using it could be faster if its price is right. We would then live with a second copy of every contact and depend on its pricing.
- **Holding customers' contacts.** climbOS becomes responsible for far more personal data. The privacy policy, export and deletion must be ready before outside customers join stage 1.

## Decisions for you

1. **Is stage 1 the CRM?** I'd say yes, because every other part needs the customer record.
2. **Shall we ask Twenty for a price** for more than 5 workspaces before building? It's one email, and the answer is the strongest argument either way.
3. **Who owns Livoform?** Its notes name a US company as operator. That should be settled before it becomes part of climbOS.

## Not verified

Twenty's price, whether your three apps run today, whether their code includes copied open-source parts, how Convex bills index writes, and whether Resend allows sending on behalf of our customers. This is also not legal advice.
