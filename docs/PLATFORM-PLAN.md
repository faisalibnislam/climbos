# climbOS platform: the final plan

December 20, 2026. This replaces the plan written earlier the same day. It includes what the owner decided since then and what I found by reading Twenty's source (commit `e9f8331a`).

## What we're building

climbOS finds why a website loses customers, helps fix it, and follows up with the people who were interested. It's for internal use by one or two of the owner's own teams (decided December 20, after the first version of this plan).

People see one product with one sign-in, one team and one record per customer. These are its parts:

| Part | Built from | State |
| --- | --- | --- |
| Website tests | climbOS | Live |
| Growth agent and "Ask climbOS" | climbOS | Written and passing its unit tests; not checked in a browser |
| Email verification | climbOS | Built, paused by the owner |
| CRM | Twenty, used through its API, with our own screens | To build |
| Forms | Livoform, through its API | To build |
| Meetings | Meetrao, through its API | To build |
| Segments and campaigns | Our own | To build |
| Automation | Our own builder on React Flow | To build |
| Website visits and reports | Our own | To build |
| Social posts | Influaincer, through its API | To build |
| Invoices | Involets, which needs a small API first | To build |

**Left out, as decided:** a database of people to contact, phone dialer, call recording, landing pages, full ERP, full spreadsheet app, n8n code. A support inbox waits until customers ask for it.

**Stays as it is:** Convex, the website test engine, credits, invite only, nothing for sale.

## How we use Twenty

We run Twenty **unmodified** and reach it only through its API. No fork and nothing to publish. One install allows 5 workspaces without a key, and we need one or two.

Two things from its licence to keep in mind:

- A product that only talks to Twenty through its API isn't covered by the AGPL, so climbOS's own code stays private.
- 880 of Twenty's server files carry its commercial licence, including the permissions engine. Running the official release free, as Twenty offers it, is fine as I read it. Publishing those files in a changed fork is not. Selling climbOS to outside teams later would need Twenty's written agreement first.

The CRM sits behind one contract (`packages/crm`). Screens, campaigns and automations never call Twenty directly, so it can be replaced without redoing them.

## How it fits together

```
Browser and Mac app
        │
climbOS web server (Vercel) ──── ChatGPT, Claude, API
        │
climbOS on Convex: people, teams, credit, tests, consent, history,
segments, campaigns, automations, visits
        │
        ├── packages/crm ── Twenty (Postgres, Redis): people, companies, deals, tasks, notes
        ├── Livoform, Meetrao, Influaincer, Involets: API and signed webhooks
        ├── Amazon SES or Resend: campaign email
        └── Runner on Fly: Claude, browsers, email checks
```

**Who owns what.** Twenty is the only place people, companies, deals, tasks and notes are stored. Convex holds everything climbOS adds, keyed by Twenty's record id. Email addresses are the second key, so a form answer finds the right person.

**One history.** Every module writes to one `happenings` table: form filled, meeting booked, email opened, deal moved, website problem fixed. The contact page, segments, automations and reports all read from it.

**Consent comes first.** Each address has a state: agreed, not agreed or stopped. Imported people start as *not agreed*. Campaigns and automations can't send marketing email to anyone who hasn't agreed, and the check runs at the moment of sending.

## What each part does in this build

1. **CRM.** People, companies, deals, tasks and notes. Tables that edit in place, a deal board, filters, saved views, custom fields, history, duplicate checks and merging. Import from CSV, Excel, paste or Google Sheets, with column matching, a preview, "fill in, replace or skip" for people already there, and undo. Export at any time.
2. **Forms and meetings.** Connect Livoform and Meetrao, choose which forms and meeting types matter, and match their fields once. Answers and bookings arrive on the right person within seconds.
3. **Segments and campaigns.** Segments from any field or happening, live or fixed. An email editor, test sends, a schedule, unsubscribe in one click, a page where people choose what they get, and results for each campaign.
4. **Automation.** When this happens, wait, check, then act. People start from a ready-made recipe, such as "Follow up after a form", and can open it on a canvas. Each one gets a test run and a person's approval before it goes live, and stops when someone replies or unsubscribes. Every run shows what it did and why. It connects to other apps by webhook first; Activepieces' MIT connectors come after that.
5. **Website visits and reports.** A small script of our own, off until the visitor agrees. Reports join visits, forms, campaigns and deals.
6. **Social and invoices.** See planned posts and results from Influaincer. Make an invoice from a deal with Involets.
7. **Growth agent.** It starts from website tests, as written today. Once the other parts exist it also reads visits, forms, campaigns and deals, and proposes a segment, email or automation to approve.
8. **Ask climbOS, API and MCP.** Every part adds its actions to the shared tool list, so the assistant, ChatGPT and Claude can all use them. Dropping a sheet and typing "add these to contacts" works once import exists.
9. **Email verification** joins import, forms and campaigns, behind its existing switch.

## Build order and who does what

Three Opus 5.5 agents at medium effort run at a time, because twelve at once froze this Mac in December. Each owns its own files. Only I touch the shared ones.

| Step | Work | Owner |
| --- | --- | --- |
| 0 | Shared base: tables, function list, navigation, the `packages/crm` contract, `happenings`, consent, and the table, board and side panel components | Me |
| 1 | **A** CRM server: Twenty client, import, merge, export. **B** CRM screens. **C** Forms and meetings | 3 agents |
| 2 | **D** Segments and campaigns. **E** Automation. **F** Visits and reports | 3 agents |
| 3 | **G** Social and invoices. **H** Growth agent, assistant, API and MCP. **I** Home page, settings, search and email checks | 3 agents |
| 4 | Join, full tests, a walkthrough in a real browser, security and licence check, handoff | Me |

**Each part is done when** its types and tests pass, the walkthrough uses it from start to finish, every wait shows progress, every empty page says what to do next, and a member of another team can't read it.

Tests run against stand-ins, as they do today, so nothing outside is contacted. Twenty runs on this Mac, so the CRM is also checked against the real one.

## Safety

- Each team has its own Twenty workspace and key. Keys are stored encrypted and never reach the browser.
- Nothing is sent, spent, shared or deleted without a person's yes. Automations get that yes once, when they go live, with a limit on emails per person.
- Incoming webhooks are signed, and a repeated delivery does nothing.
- A person can be exported or erased from climbOS and Twenty in one step.
- Only code under MIT, Apache or BSD licences goes into climbOS. Twenty's code is never copied.

## What stays off until the owner acts

| Needed | For |
| --- | --- |
| A server for Twenty with Postgres and Redis (monthly cost, not measured yet) | The CRM going live |
| Amazon SES account, or Resend's OK to send for customers | Campaigns that really send |
| API keys from Livoform, Meetrao and Influaincer | Real forms, meetings and posts |
| Social network app reviews for Influaincer | Publishing posts |
| Port-25 server and MillionVerifier account | Email checks |
| Updated privacy policy | Emailing people and recording website visits |

**Later:** one sign-in across all five products. It needs changes in each of the other four apps, so this build connects them with keys instead.

## Risks

- **Size.** This is several products, so each part has to be useful by itself.
- **Two databases.** Twenty can be slow or down. climbOS shows the last known record with a note and retries. It never drops a form answer.
- **Email reputation.** One careless campaign can hurt delivery for all our mail. That's why we need consent checks, sending limits and a verified domain.
