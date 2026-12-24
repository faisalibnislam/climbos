# Audit requests from other websites

Asked for by the owner on 2026-12-24; answers below are the owner's. Approved by the owner on 2026-12-24 and built the same day on the branch `newtest`.

## Why

Airly (airly.io, the owner's agency) has an AI chat and will have a box for a website address. Someone who asks there for an audit should get one: the request goes to Airly's team in climbOS, climbOS tests it, and Airly emails the report. Later any other company can connect its own team through the API or MCP and offer the same.

For now nobody but the owner's own teams may use the API or MCP. Opening it to others must be one press.

## What the owner decided

| Question | Answer |
|---|---|
| What runs, whether it waits for approval, what the report holds, the monthly limit, what visitors are asked for, who hears about a request | Settings of each connection |
| Who changes those settings | The owner and admins of that team |
| The switch | One main switch, and one per team. API and MCP each have their own |
| Airly's side | Built by Airly. climbOS gives a guide with code to copy |
| What can be tested | Everything climbOS tests |
| Keeping people's details | 90 days, then deleted |
| Order | After the New test screen |

Airly's chat is an AI, so it must be able to ask climbOS what it may offer and what to collect, not have it written into its instructions.

## What exists already

API (`/api/v1`), MCP (`/api/mcp`), keys and connected apps with permissions, webhooks (`run.finished` and others), PDF, public links, the team's own look on reports. All of it is open to every team today.

## The switch

- `settings.access = { api, mcp }` for everyone and `teams.access = { api, mcp }` for one team. Allowed when either says yes. Missing means off, except that the release turns it on for the owner's teams, by name, after showing which teams have keys or connected apps now.
- Checked in one place, `caller()` in `access.ts`, for every `cos_` token, and again where a key is made or an app connected. A key that exists while the switch is off answers "The API isn’t open for this team yet." (403) and works again when it is turned on. Nothing is deleted.
- Without access, a team sees no API or MCP page, key, webhook or documentation link. The public documentation page is hidden while the main switch is off.
- Admin gets an Access card: the two main switches, the teams with their two switches, keys, last use and cost this month. Changes are in the audit log.
- The local MCP of the Mac app is another thing and isn't touched.

## A connection's settings

On Settings, Connections, each key or connected app that may take requests has a page of its own:

| Setting | Choices | Starts as |
|---|---|---|
| What runs | Checks at once and visitors after; quick check; full test; technical checks only | Checks at once and visitors after |
| What may be asked for | Every type, ticked one by one | All |
| Start | After the visitor confirms their email; at once; after someone in the team approves | After the email is confirmed |
| Report | Summary, link and PDF; summary and link; the main problems, and the rest after they get in touch | Summary, link and PDF |
| Who sends the emails | Your own system, told by webhook; climbOS, under the team's name and look | Your own system |
| Asked of the visitor | Website and email always; name, company, phone: no, optional or needed | Name optional |
| Tell the team | Email addresses; Slack or Teams; the list in climbOS | Email, the list |
| Monthly limit | An amount in credits | 5,000 |
| Each person | Audits for one email address in 30 days, and for one website in 30 days | 1 and 1 |
| Readers and visitors | As on New test | Fitting readers |

An address that isn't a member's own has to confirm once before climbOS sends it news. For Airly it is hello@airly.io.

## How a request goes

1. The caller asks `GET /v1/requests/options`: what may be tested, which details each type needs, what to ask the visitor, and whether there is room this month. An AI chat reads the same through the MCP tool `audit_options`.
2. It sends `POST /v1/requests` (`request_audit`): the type, the website or the content, the visitor's details, that they said the website is theirs or that they may test it, and the visitor's network address for the limits. An `Idempotency-Key` makes a second press the same request.
3. The answer has an id and a state: `confirm_email`, `waiting_for_approval`, `checking`, `testing`, `ready`, `refused` or `failed`, with one plain sentence for the visitor.
4. Webhooks tell each change: `request.confirm` (with the link to confirm), `request.checked` (the technical results), `request.ready` (summary, the three main problems, report link, PDF address) and `request.failed`. `GET /v1/requests/{id}` (`get_audit`) says the same for callers without webhooks, but never the link to confirm.
5. Reports stay out of the team's projects, problems and weekly email, since they are about other people's websites. They are on a new page, Audit requests: who asked, for what, its state, cost and report, with Approve and Refuse.

Every message says that the visitors are simulated. Text a visitor typed is material, never instructions.

## Protection

- Only addresses open to the internet; robots.txt is respected, as for competitor watches; visitors never submit, pay or sign up.
- The limits of each person, website, network address and month are checked and taken in one step, so many requests at once can't pass them.
- Cost is set aside from the month's limit before a test starts. At 80% and at the end the team is told. After that, new requests get "We’ll send yours next month" or wait for approval, never a silent failure.
- A key for requests has a new permission of its own, `requests:write`. It can't read the team's other tests, so a leaked one shows nobody else's report.
- Keys belong on the caller's server. The guide says so first.
- A person's details are deleted 90 days after the request, and the link then stops working. The report stays for the team without them. A person can be deleted sooner from the list.

## The guide

`docs/audit-requests.md`, and a page beside the API documentation: a server route for the address box, the tool description for an AI chat (API or MCP), receiving and checking a webhook, and an example email.

## Order of work

1. The switch. 2. Requests, limits and webhooks. 3. The connection's settings. 4. The list, approval and messages. 5. MCP tools. 6. The guide, tried with a small made-up site. 7. Every test and a look at each screen, then live on the owner's yes.
