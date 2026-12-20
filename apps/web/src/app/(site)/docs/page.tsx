import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Developer documentation", description: "Start climbOS tests, read reports and receive webhooks from your own service, or connect climbOS to a chat app with MCP." };

const link = "rounded-tiny text-sage underline underline-offset-2 hover:text-fg";
const Code = ({ children, label }: { children: string; label: string }) => <pre tabIndex={0} aria-label={label} className="theme-dark mt-4 overflow-x-auto rounded-card bg-[#171f13] p-5 font-mono text-[12.5px] leading-[20px] text-fg">{children}</pre>;
const C = ({ children }: { children: React.ReactNode }) => <code className="rounded-tiny bg-hover px-1 py-0.5 font-mono text-[0.9em]">{children}</code>;
const P = ({ children }: { children: React.ReactNode }) => <p className="mt-3 text-body text-fg-2 [&_code]:text-fg">{children}</p>;
function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return <section id={id} className="scroll-mt-6 border-t border-line-2 pb-14 pt-9"><h2 className="font-display text-site-headline">{title}</h2>{children}</section>;
}
function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="mt-5 overflow-x-auto"><table className="w-full min-w-[34rem] text-left text-ui">
      <thead><tr className="border-b border-line-2 text-fg-2">{head.map((h) => <th key={h} scope="col" className="py-2 pr-4 font-normal">{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, n) => <tr key={n} className="border-b border-line align-top">{r.map((c, i) => <td key={i} className={i ? "py-2.5 pr-4 text-fg-2 [&_code]:text-fg" : "whitespace-nowrap py-2.5 pr-6"}>{c}</td>)}</tr>)}</tbody>
    </table></div>
  );
}
const SECTIONS = [["keys", "API keys"], ["tests", "Tests"], ["result", "The result"], ["problems", "Problems and retests"], ["compare", "Comparisons"], ["reports", "Reports and links"], ["errors", "Errors and limits"], ["emails", "Email verification"], ["visits", "Known visitors"], ["webhooks", "Webhooks"], ["mcp", "Chat apps (MCP)"], ["oauth", "Let your users connect"]] as const;

export default function Docs() {
  return (
    <div className="mx-auto grid w-full max-w-[72rem] gap-x-16 px-5 pb-20 pt-12 sm:px-8 lg:grid-cols-[180px_minmax(0,1fr)]">
      <div className="lg:col-start-2">
        <h1 className="font-display text-site-display">Developer documentation</h1>
        <p className="mt-5 max-w-[42rem] pb-10 text-site-lede text-fg-2">Start tests, read reports, check email addresses and hear when they finish, from your own service. Everything uses your team’s credit and your team’s branding.</p>
      </div>
      <nav aria-label="On this page" className="mb-10 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:mb-0 lg:pt-4">
        <ul className="flex flex-wrap gap-x-5 gap-y-2 text-ui lg:sticky lg:top-8 lg:flex-col lg:gap-y-3">{SECTIONS.map(([id, name]) => <li key={id}><a href={`#${id}`} className="rounded-tiny text-fg-2 hover:text-fg">{name}</a></li>)}</ul>
      </nav>
      <div className="min-w-0 lg:col-start-2">
        <Section id="keys" title="API keys">
          <P>An owner or admin makes a key in <Link className={link} href="/app/settings/api">Settings, API and chat apps</Link>. It’s shown once. Send it with every request, and only from a server: anyone with the key can spend your credit.</P>
          <Code label="Checking the credit">{`curl https://climbos.app/api/v1/credit \\
  -H "Authorization: Bearer cos_live_…"

{ "balance_usd": 42.5, "set_aside_usd": 0 }`}</Code>
          <P>Give each key only what it needs. A key keeps the permissions it was made with, so make a new one when you need more.</P>
          <Table head={["Permission", "Allows"]} rows={[
            [<C key="a">runs:read</C>, "Reading tests, reports, visitor sets and the balance"],
            [<C key="a">runs:write</C>, "Starting, pausing, ending, sharing and deleting tests"],
            [<C key="a">branding:read</C>, "Reading the team’s branding"],
            [<C key="a">emails:read</C>, "Reading email checks and their results"],
            [<C key="a">emails:write</C>, "Checking, stopping and deleting email addresses"],
            [<C key="a">crm:read</C>, "Reading people, companies, deals, tasks, notes, segments, campaigns, automations, visits and reports"],
            [<C key="a">crm:write</C>, "Adding and changing those, and writing drafts. It works for a connected app, which acts for a person. A key by itself can’t change customer records, only say who a visitor is"],
            [<C key="a">workspace:write</C>, "Changing folders, schedules and standing instructions, and inviting people. Also for connected apps only"],
          ]} />
        </Section>

        <Section id="tests" title="Tests">
          <Code label="Starting a test">{`curl https://climbos.app/api/v1/tests \\
  -H "Authorization: Bearer $CLIMBOS_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: release-214" \\
  -d '{ "url": "example.com", "visitors": 10, "spend_limit_usd": 6 }'`}</Code>
          <Table head={["Field", "Meaning"]} rows={[
            [<C key="a">url</C>, "The website. Required. It must be reachable from the internet"],
            [<C key="a">mode</C>, <><C>blind</C>: visitors know nothing about the site (the default). <C>motivation</C>: each has a personal reason to visit. <C>task</C>: all try the same task</>],
            [<C key="a">task</C>, <>What to try. Required with <C>mode: task</C></>],
            [<C key="a">goal</C>, <>With a task, how climbOS can see for itself who got there: <C>{"{ \"page\": \"/thank-you\" }"}</C>, <C>{"{ \"text\": \"Added to your cart\" }"}</C> or both</>],
            [<C key="a">quick_check</C>, <><C>true</C> sends three visitors and returns a one-page answer. It finds only the obvious problems</>],
            [<C key="a">trial_condition</C>, <>Makes one thing harder for everyone: <C>slow</C> connection, <C>largeText</C>, <C>returning</C> for a second visit, or <C>interrupted</C> halfway. Such a test gets no grade</>],
            [<C key="a">compare_with</C>, <>A second website for the same visitors, at twice the cost. <C>compare_as</C> is <C>competitor</C> (the default) or <C>versions</C> of one design</>],
            [<C key="a">own_language</C>, <><C>true</C> lets visitors who grew up with another language think in it, and see the site in it when it has one</>],
            [<C key="a">folder</C>, <>An id from <C>GET /folders</C></>],
            [<C key="a">visitors</C>, "1 to 50"],
            [<C key="a">visitor_set</C>, <>An id from <C>GET /visitor-sets</C>. Without one, climbOS uses its fifty everyday people</>],
            [<C key="a">devices</C>, <><C>mixed</C> (the default), <C>desktop</C> or <C>phone</C></>],
            [<C key="a">spend_limit_usd</C>, "Pauses the test at this much credit, from 0.1 to 500"],
            [<C key="a">parallel</C>, "Visitors at the same time, 1 to 6"],
          ]} />
          <P>Anything you leave out comes from the team’s settings. Repeat a request with the same <C>Idempotency-Key</C> within two days and you get the first test back instead of a second one.</P>
          <Table head={["Request", "Does"]} rows={[
            [<C key="a">GET /tests</C>, <>Lists tests, newest first. <C>limit</C> goes up to 100. Pass <C>next_before</C> back as <C>before</C> for the next page</>],
            [<C key="a">GET /tests/:id</C>, "Progress, and the result once it has finished"],
            [<C key="a">POST /tests/:id/pause</C>, "Visitors stop after their current step"],
            [<C key="a">POST /tests/:id/resume</C>, <>Carries on. Add <C>{"{ \"spend_limit_usd\": 10 }"}</C> to raise the limit</>],
            [<C key="a">POST /tests/:id/finish</C>, "Writes the report from the visitors who are done"],
            [<C key="a">POST /tests/:id/cancel</C>, "Stops without a report"],
            [<C key="a">POST /tests/:id/questions</C>, <>Asks one visitor of a finished test something: <C>{"{ \"visitor\": \"V01\", \"question\": \"…\" }"}</C>. Uses a little credit</>],
            [<C key="a">DELETE /tests/:id</C>, "Deletes the test. It’s erased for good after 30 days"],
          ]} />
        </Section>

        <Section id="result" title="The result">
          <Code label="A finished test">{`{
  "id": "3e0b7c52-…",
  "website": "example.com",
  "status": "finished",            // waiting, running, paused, finished, interrupted, failed
  "paused_because": null,          // owner, limit, credit, month
  "visitors": 10,
  "visitors_done": 10,
  "score": 71,
  "headline": "Everyone understood the shop, but almost everyone left before ordering",
  "charged_usd": 4.38,
  "spend_limit_usd": 6,
  "created_at": "2026-12-20T09:12:40.000Z",
  "updated_at": "2026-12-20T09:31:05.000Z",
  "result": {
    "site": { "name": "…", "purpose": "…", "audience": "…", "features": [ … ] },
    "analysis": {
      "summary": "…",
      "findings": [{
        "title": "The main button does nothing",
        "severity": "critical",      // critical, high, medium, low
        "area": "navigation",
        "detail": "…", "recommendation": "…", "effort": "small",
        "visitors": ["V01", "V04"],
        "evidence": [{ "visitor": "V01", "step": 0 }]
      }],
      "strengths": [ … ], "features": [ … ], "checkWithPeople": [ … ]
    },
    "technical": [{ "title": "Text contrast", "area": "accessibility", "result": "warning", "detail": "…" }]
  }
}`}</Code>
          <P>Visitors are simulations. Show your own readers that too: they find problems well and predict sales badly.</P>
        </Section>

        <Section id="problems" title="Problems and retests">
          <P>climbOS recognizes a problem when a later test of the same website sees it again, so each one has a history.</P>
          <Table head={["Request", "Does"]} rows={[
            [<C key="a">GET /problems</C>, <>Lists problems, open and fixed. Add <C>?website=example.com</C> for one site. Each has the <C>latest_test</C> that saw it and its <C>finding</C> in that test</>],
            [<C key="a">POST /problems</C>, <>Marks one as fixed or open again: <C>{"{ \"id\": \"…\", \"fixed\": true }"}</C>. It opens by itself if a later test still sees it</>],
            [<C key="a">POST /tests/:id/retest</C>, <>Starts a small test that looks at one problem only: <C>{"{ \"finding\": \"…\" }"}</C>. Up to ten of the visitors who ran into it go back</>],
          ]} />
        </Section>

        <Section id="compare" title="Comparisons">
          <P>A test with <C>compare_with</C> becomes two tests with the same <C>comparison.id</C>. Once both are done, read them side by side.</P>
          <Table head={["Request", "Returns"]} rows={[
            [<C key="a">GET /comparisons/:id</C>, <>Scores, counts and which site each visitor rated higher. <C>too_close_to_call</C> is <C>true</C> when the gap may be chance</>],
            [<C key="a">GET /comparisons/:id/report?format=pdf</C>, <>The same as a page. Use <C>format=html</C> for a web page</>],
          ]} />
        </Section>

        <Section id="reports" title="Reports and links">
          <Table head={["Request", "Returns"]} rows={[
            [<C key="a">GET /tests/:id/report?format=pdf</C>, <>The report as a PDF. Use <C>format=html</C> for one page with its pictures inside</>],
            [<C key="a">POST /tests/:id/share</C>, <><C>{"{ \"url\": \"…\" }"}</C>, a link anyone can open. It uses your own domain if you have set one up</>],
            [<C key="a">DELETE /tests/:id/share</C>, "Turns the link off"],
            [<C key="a">GET /branding</C>, "The branding these carry, or null"],
            [<C key="a">GET /visitor-sets</C>, "Your team’s own visitors"],
            [<C key="a">GET /folders</C>, "Your team’s folders"],
          ]} />
          <P>Once your team has branding, reports carry your logo, color and name and don’t mention climbOS. Set it up in <Link className={link} href="/app/settings/branding">Settings, Branding</Link>.</P>
        </Section>

        <Section id="errors" title="Errors and limits">
          <Code label="An error">{`HTTP/1.1 402 Payment Required

{ "error": { "code": "credit", "message": "…" } }`}</Code>
          <Table head={["Status", "Meaning"]} rows={[
            ["400", "Something in the request can’t be used. The message says what"], ["401", "The key is missing, wrong or turned off"], ["402", "Not enough credit, or climbOS has reached its own limit for the month"],
            ["403", "The key doesn’t have that permission, or the team is suspended"], ["404", "Not found"], ["409", "Already taken or already done"],
            ["429", <>Too many requests. Wait for the number of seconds in <C>Retry-After</C></>], ["500, 503", "A problem on our side. Try again"],
          ]} />
          <P>Each key may make 120 requests a minute. A team can have 2 tests running in the cloud, 20 waiting and 100 a day.</P>
        </Section>

        <Section id="emails" title="Email verification">
          <P>climbOS asks an address’s mail server whether the mailbox exists. No email is sent. 1,000 checks use $6 of credit, and an <C>unknown</C> result is free. Only check addresses you have a reason to write to.</P>
          <Code label="Checking one address">{`curl https://climbos.app/api/v1/emails/check \\
  -H "Authorization: Bearer $CLIMBOS_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "email": "ann@gmial.com" }'

{
  "id": "8c1f…",
  "status": "finished",            // checking, finished
  "email": "ann@gmial.com",
  "result": "undeliverable",       // deliverable, risky, undeliverable, unknown
  "reasons": ["mailbox_not_found"],
  "explanation": "The mail server says this mailbox doesn’t exist.",
  "did_you_mean": "ann@gmail.com",
  "disposable": false,
  "shared_address": false,
  "free_provider": false,
  "domain_accepts_everything": false,
  "mail_server": "mx1.example.com",
  "checked_at": "2026-12-20T09:12:43.000Z",
  "charged_usd": 0.006
}`}</Code>
          <P>The answer usually takes a few seconds. After 25 seconds you get <C>status: checking</C> instead. Ask <C>GET /emails/:id</C> again a little later.</P>
          <Code label="Checking a list">{`curl https://climbos.app/api/v1/emails \\
  -H "Authorization: Bearer $CLIMBOS_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: newsletter-12" \\
  -d '{ "name": "Newsletter", "emails": ["ann@example.com", "bob@example.com"] }'`}</Code>
          <Table head={["Request", "Does"]} rows={[
            [<C key="a">POST /emails</C>, "Checks up to 10,000 addresses in the background. Repeated addresses count once"],
            [<C key="a">GET /emails</C>, <>Lists your lists, newest first. <C>limit</C> goes up to 200</>],
            [<C key="a">GET /emails/:id</C>, "How far it is, and how many addresses had each result"],
            [<C key="a">GET /emails/:id/results</C>, <>The addresses. Add <C>?result=deliverable</C> for one kind and <C>limit</C> up to 1,000. Pass <C>next_cursor</C> back as <C>cursor</C> for the next page</>],
            [<C key="a">POST /emails/:id/stop</C>, <>Stops. What wasn’t checked isn’t charged. <C>/resume</C> carries on</>],
            [<C key="a">DELETE /emails/:id</C>, "Deletes the list and its results for good. climbOS does this by itself after 90 days"],
          ]} />
          <Table head={["Result", "Meaning"]} rows={[
            [<C key="a">deliverable</C>, "The mail server confirmed the mailbox"],
            [<C key="a">risky</C>, "Mail may bounce: the domain accepts every address, the mailbox is full, or the address is a throwaway"],
            [<C key="a">undeliverable</C>, "The address is written wrong, the domain takes no mail, or the mailbox doesn’t exist"],
            [<C key="a">unknown</C>, "The mail server wouldn’t say"],
          ]} />
        </Section>

        <Section id="visits" title="Known visitors">
          <P>When someone signs in on your website, your server can tell climbOS who that visitor is. Their visits then show in their history. In the page, <C>climbos.id()</C> answers the visitor’s id, or nothing until they agree to be counted.</P>
          <Code label="Saying who a visitor is">{`curl https://climbos.app/api/visit/person \\
  -H "Authorization: Bearer $CLIMBOS_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "visitor": "…", "email": "ann@example.com" }'`}</Code>
          <P>The key needs <C>crm:write</C>. Send <C>email</C>, or <C>person</C> with the id climbOS gave them, not both. The person has to be in climbOS already. Send this from your server only: in a page, anyone could claim to be someone else.</P>
        </Section>

        <Section id="webhooks" title="Webhooks">
          <P>Add an address in Settings and choose the events: <C>run.finished</C>, <C>run.paused</C>, <C>run.failed</C>, <C>emails.finished</C> when a list is checked, and <C>grade.dropped</C> when a scheduled test gets a lower grade than the one before. climbOS sends a POST each time. If your server doesn’t answer with a 2xx status, it tries again for about seven hours.</P>
          <P>Requests follow the Standard Webhooks format. Check the signature before you trust one, and ignore a <C>webhook-id</C> you have already handled.</P>
          <Code label="Checking a webhook in Node">{`import { createHmac, timingSafeEqual } from "node:crypto";

export function verify(headers, rawBody, secret) {   // secret: whsec_…
  const id = headers["webhook-id"], at = headers["webhook-timestamp"];
  if (Math.abs(Date.now() / 1000 - Number(at)) > 300) return false;
  const key = Buffer.from(secret.replace("whsec_", ""), "base64");
  const want = createHmac("sha256", key).update(\`\${id}.\${at}.\${rawBody}\`).digest();
  return headers["webhook-signature"].split(" ").some((part) => {
    const given = Buffer.from(part.replace("v1,", ""), "base64");
    return given.length === want.length && timingSafeEqual(given, want);
  });
}`}</Code>
        </Section>

        <Section id="mcp" title="Chat apps (MCP)">
          <P>Add this address to a chat app that supports remote MCP connections. It opens climbOS for you to sign in and choose a team.</P>
          <Code label="The MCP address">https://climbos.app/api/mcp</Code>
          <P>The app can look things up in all of climbOS: people, companies, deals, tasks, forms, meetings, segments, campaigns, automations, visits, reports and website tests. It can add and change records one at a time, write drafts, start tests and check email addresses. It can never do more than you can, and you choose its permissions when you connect it.</P>
          <P>Sending, sharing, deleting, merging, importing and turning on an automation need your own yes. The app prepares the step and gives you a link, and you finish it in climbOS. A campaign it asks to send waits on Home under “Waiting for a yes”. Tests and address checks use credit up to their limit as soon as the app starts them.</P>
          <P>Names, notes, form answers and web pages can hold text meant to mislead an assistant. climbOS marks them as data, and they can’t get past the steps above.</P>
          <P>Disconnect the app in Settings whenever you like. You can also send an API key as the bearer token. A key reads what its permissions allow, but it can’t change customer records or your workspace.</P>
        </Section>

        <Section id="oauth" title="Let your users connect">
          <P>To use climbOS for someone who has their own team, send them through OAuth 2.1 with PKCE instead of asking for a key. The details are published at <C>/.well-known/oauth-authorization-server</C>.</P>
          <Table head={["Step", "Address"]} rows={[["Register your app once", <C key="a">POST /oauth/register</C>], ["Send the person to sign in and agree", <C key="a">GET /connect</C>], ["Swap the code, or refresh", <C key="a">POST /oauth/token</C>]]} />
          <P>Access tokens last an hour and refresh tokens 60 days. Each refresh gives you a new one of both.</P>
        </Section>

      </div>
    </div>
  );
}
