import Link from "next/link";
import { notFound } from "next/navigation";
import { cloud } from "@/server/cloud";
import { token } from "@/server/session";
import { openings } from "@/site/state";
import { meta } from "@/site/seo";
import { shown, STOPS_EXAMPLE } from "@/lib/api-examples";
import { partsOpen, PartsDocs } from "@/site/api-parts";
import { C, Code, P, Section, Table } from "@/site/docs-parts";

export const metadata = meta("/docs");

const link = "rounded-tiny text-sage underline underline-offset-2 hover:text-fg";
/** What is met part by part has a section only while it can be started. */
const SECTIONS = () => [["keys", "API keys"], ["tests", "Tests"], ["subject", "Emails, ads and documents"], ...(partsOpen() ? [["parts", "Writing, video, sound and ideas"]] : []), ["result", "The result"], ["problems", "Problems and retests"], ["critics", "Marketing critics"], ["desk", "Desk tools"], ["compare", "Comparisons"], ["reports", "Reports and links"], ["errors", "Errors and limits"], ["access", "Sites that turn climbOS away"], ["webhooks", "Webhooks"], ["requests", "Audit requests"], ["mcp", "Chat apps (MCP)"], ["oauth", "Let your users connect"]] as [string, string][];

/** Someone signed in whose team is let in reads it before it is public. */
async function letIn() {
  const t = await token();
  if (!t) return false;
  const me = await cloud("auth.me", { token: t }).catch(() => null);
  if (me?.stage !== "full" || !me.team) return false;
  return Boolean((await cloud("teams.get", { token: t, team: me.team }).catch(() => null))?.doors.api);
}
export default async function Docs() {
  if (!(await openings()).api && !(await letIn())) notFound();
  return (
    <div className="mx-auto grid w-full max-w-[72rem] gap-x-16 px-5 pb-20 pt-12 sm:px-8 lg:grid-cols-[180px_minmax(0,1fr)]">
      <div className="lg:col-start-2">
        <h1 className="font-display text-[36px] leading-[38px] tracking-[-0.04em] sm:text-[52px] sm:leading-[54px]">Developer documentation</h1>
        <p className="mt-5 max-w-[42rem] pb-10 text-site-lede text-fg-2">Start tests, read reports and hear when they finish, from your own service. Everything uses your team’s credits and your team’s branding.</p>
      </div>
      <nav aria-label="On this page" className="mb-10 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:mb-0 lg:pt-4">
        <ul className="flex flex-wrap gap-x-5 gap-y-2 text-ui lg:sticky lg:top-8 lg:flex-col lg:gap-y-3">{SECTIONS().map(([id, name]) => <li key={id}><a href={`#${id}`} className="rounded-tiny text-fg-2 hover:text-fg">{name}</a></li>)}</ul>
      </nav>
      <div className="min-w-0 lg:col-start-2">
        <Section id="keys" title="API keys">
          <P>An owner or admin makes a key in <Link className={link} href="/app/settings/connections">Settings, API and apps</Link>. It’s shown once. Send it with every request, and only from a server: anyone with the key can use your credits.</P>
          <Code label="Checking your credits">{`curl https://climbos.app/api/v1/credit \\
  -H "Authorization: Bearer cos_live_…"

{ "credits": 4250, "credits_set_aside": 0 }`}</Code>
          <P>Give each key only what it needs.</P>
          <Table head={["Permission", "Allows"]} rows={[
            [<C key="a">runs:read</C>, "Reading tests, reviews, business briefs, reports, visitor sets and the balance"],
            [<C key="a">runs:write</C>, "Starting, pausing, ending, sharing and deleting tests and reviews, and writing business briefs"],
            [<C key="a">branding:read</C>, "Reading the team’s branding"],
          ]} />
        </Section>

        <Section id="tests" title="Tests">
          <Code label="Starting a test">{`curl https://climbos.app/api/v1/tests \\
  -H "Authorization: Bearer $CLIMBOS_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: release-214" \\
  -d '{ "url": "example.com", "visitors": 10, "credits_limit": 600 }'`}</Code>
          <Table head={["Field", "Meaning"]} rows={[
            [<C key="a">url</C>, "The website. Needed to test a website, and must be reachable from the internet"],
            [<C key="a">subject</C>, <>What to test when it isn’t a website, such as an email. It needs no <C>url</C>. See <a className={link} href="#subject">Emails, ads and documents</a></>],
            [<C key="a">mode</C>, <><C>motivation</C>: each has a personal reason to visit (the default). <C>blind</C>: visitors know nothing about the site. <C>task</C>: all try the same task. With a <C>subject</C>, <C>task</C> works only for a prototype, and <C>blind</C> for documents, press releases and product emails. The others use <C>motivation</C></>],
            [<C key="a">task</C>, <>What to try. Required with <C>mode: task</C></>],
            [<C key="a">goal</C>, <>With a task, how climbOS can see for itself who got there: <C>{"{ \"page\": \"/thank-you\" }"}</C>, <C>{"{ \"text\": \"Added to your cart\" }"}</C> or both</>],
            [<C key="a">quick_check</C>, <><C>true</C> sends three visitors and returns a one-page answer. It finds only the obvious problems</>],
            [<C key="a">trial_condition</C>, <>Makes one thing harder for everyone: <C>slow</C> connection, <C>largeText</C>, <C>returning</C> for a second visit, or <C>interrupted</C> halfway. Such a test gets no grade</>],
            [<C key="a">project</C>, <>With <C>subject</C>: where the test belongs, by name or id, such as <C>Job search</C>. A new name makes a new project. Without it or <C>url</C>, the test goes where the last one of its type went</>],
             [<C key="a">compare_with</C>, <>For a website test: a second website for the same visitors, at twice the cost. <C>compare_as</C> is <C>competitor</C> (the default) or <C>versions</C> of one design</>],
            [<C key="a">landing_page</C>, <>With a <C>subject</C> of type <C>searchAd</C>, <C>true</C> sends the people who click the ad on to its landing page, as a second test. Both share the limit. Without one, they get twice the team’s own</>],
            [<C key="a">own_language</C>, <><C>true</C> lets visitors who grew up with another language think in it, and see the site in it when it has one</>],
            [<C key="a">visitors</C>, "1 to 50"],
            [<C key="a">visitor_set</C>, <>An id from <C>GET /visitor-sets</C>. Without one, climbOS uses its fifty everyday people</>],
            [<C key="a">devices</C>, <><C>mixed</C> (the default), <C>desktop</C> or <C>phone</C></>],
            [<C key="a">credits_limit</C>, "Pauses the test when it has used this many credits, from 10 to 50,000"],
            [<C key="a">parallel</C>, "Visitors at the same time, 1 to 6"],
          ]} />
          <P>Anything you leave out comes from the team’s settings. Repeat a request with the same <C>Idempotency-Key</C> within two days and you get the first test back instead of a second one.</P>
          <Table head={["Request", "Does"]} rows={[
            [<C key="a">GET /tests</C>, <>Lists tests, newest first. <C>limit</C> goes up to 100. Pass <C>next_before</C> back as <C>before</C> for the next page. Add <C>finished_since</C>, a date, for only the tests that finished since then, the last to finish first</>],
            [<C key="a">GET /tests/:id</C>, "Progress, and the result once it has finished"],
            [<C key="a">POST /tests/:id/pause</C>, "Visitors stop after their current step"],
            [<C key="a">POST /tests/:id/resume</C>, <>Carries on. Add <C>{"{ \"credits_limit\": 1000 }"}</C> to raise the limit</>],
            [<C key="a">POST /tests/:id/finish</C>, "Writes the report from the visitors who are done"],
            [<C key="a">POST /tests/:id/cancel</C>, "Stops without a report. What it has cost so far isn’t given back"],
            [<C key="a">POST /tests/:id/questions</C>, <>Asks one visitor of a finished test something: <C>{"{ \"visitor\": \"V01\", \"question\": \"…\" }"}</C>. Uses a few credits</>],
            [<C key="a">DELETE /tests/:id</C>, "Deletes the test. It’s erased for good after 30 days"],
          ]} />
        </Section>

        <Section id="subject" title="Emails, ads and documents">
          <P>Send a <C>subject</C> to test something other than a website. It has a <C>type</C>, a <C>title</C>, and what that type needs in <C>text</C>, <C>link</C> or <C>fields</C>.</P>
          <Code label="Testing a newsletter">{`{ "project": "Spring campaign",
  "visitors": 10,
  "subject": {
    "type": "newsletter",
    "title": "Your spring order ships today",
    "text": "Hi Sam, …",
    "fields": { "fromAddress": "hello@example.com", "fromName": "Example" }
  } }`}</Code>
          <Table head={["Type", "What it needs"]} rows={[
            [<C key="a">page</C>, <><C>title</C>, and <C>text</C> or a public <C>link</C> to a PDF, a picture or a text file</>],
            [<><C>newsletter</C>, <C>coldEmail</C>, <C>pressRelease</C></>, <>The subject line as <C>title</C>, <C>fromAddress</C>, and <C>text</C> or a <C>link</C> to its web version. For HTML, set <C>format</C> to <C>html</C></>],
            [<C key="a">productEmail</C>, <>The same, with <C>company</C> and <C>moment</C>: <C>welcome</C>, <C>receipt</C>, <C>reset</C>, <C>trial</C>, <C>shipped</C> or <C>other</C></>],
            [<C key="a">searchAd</C>, <>The search as <C>title</C>, with <C>headlines</C> (3 to 15) and <C>descriptions</C> (2 to 4), one per line, and <C>finalUrl</C></>],
            [<C key="a">socialPost</C>, <><C>text</C>, <C>name</C> and <C>feed</C>: <C>photo</C>, <C>work</C>, <C>short</C> or <C>video</C></>],
            [<C key="a">profile</C>, <>The name as <C>title</C>, the description as <C>text</C>, <C>style</C> (<C>photo</C>, <C>work</C> or <C>short</C>) and <C>posts</C>, with an empty line between them</>],
            [<C key="a">prototype</C>, <>A share <C>link</C> that anyone can view, and <C>device</C>: <C>phone</C> or <C>desktop</C></>],
            [<><C>proposal</C>, <C>onePager</C></>, <><C>title</C> and <C>text</C>. A line that starts with # is a heading</>],
            [<C key="a">jobPost</C>, <>The job as <C>title</C>, <C>text</C> and <C>company</C></>],
            [<C key="a">aiAnswer</C>, <>The brand as <C>title</C>, and what buyers ask about as <C>category</C></>],
            [<C key="a">brandVoice</C>, <><C>company</C>, and every piece in <C>text</C>, each after a line such as <C>=== Home page ===</C></>],
            [<C key="a">support</C>, <><C>company</C>, and every exchange in <C>text</C> after a line such as <C>=== Exchange 1 ===</C>, with <C>--- reply ---</C> before the reply</>],
            [<C key="a">application</C>, <>The subject line as <C>title</C>, <C>fromAddress</C> and <C>text</C>. <C>role</C> says which job it is for</>],
            [<C key="a">cv</C>, <><C>title</C> and <C>text</C>. <C>role</C> is the job, and <C>ad</C> the text of the job ad</>],
            [<C key="a">portfolio</C>, <>Its address as <C>link</C>. The test is kept with that website</>],
            [<C key="a">message</C>, <><C>text</C>, and <C>form</C>: <C>phone</C> or <C>email</C>. <C>to</C> says who it is for. By email it also needs <C>title</C> and <C>fromAddress</C></>],
            [<C key="a">invitation</C>, <><C>text</C>, and <C>form</C>: <C>email</C> or <C>card</C>. By email it also needs <C>title</C> and <C>fromAddress</C></>],
            [<C key="a">fundraiser</C>, <>Its address as <C>link</C>, or its words as <C>text</C>. Nobody gives</>],
          ]} />
          <P>Everything besides <C>type</C>, <C>title</C>, <C>text</C> and <C>link</C> goes in <C>fields</C>. Only <a href="#requests" className={link}>audit requests</a> can carry files, so your own tests of a deck, a banner, a social ad, an email sequence, an app listing or a video’s thumbnail start in climbOS. You can read their results here.</P>
          <P>These tests aren’t compared with earlier ones, and their findings stay in their own report instead of the list of problems.</P>
        </Section>

        <PartsDocs />

        <Section id="result" title="The result">
          <Code label="A finished test">{`{
  "id": "3e0b7c52-…",
  "website": "example.com",
  "project": { "id": "example.com", "name": "example.com" },
  "tested": "website",             // or a type, such as coldEmail
  "name": null,                    // what you called it, or an email's subject line
  "group": { "id": "us-shoppers", "name": "US online shoppers" },
  "study": null,                   // tests of several groups share one
  "status": "finished",            // queued, running, paused, finished, interrupted, failed
  "paused_because": null,          // owner, limit, credit, month
  "visitors": 10,
  "visitors_done": 10,
  "score": 71,
  "headline": "Everyone understood the shop, but almost everyone left before ordering",
  "credits_used": 438,
  "credits_limit": 600,
  "created_at": "2026-12-20T09:12:40.000Z",
  "updated_at": "2026-12-20T09:31:05.000Z",
  "copy": null,                   // saved_at and pages, when visitors went through a saved copy of the website
  "finished_at": "2026-12-20T09:31:05.000Z",  // null until the report is ready
  "url": "https://climbos.app/app/tests/…",   // for people signed in to the team
  "problems": {                    // null until the report is ready
    "critical": 1, "high": 2, "medium": 4, "low": 1,
    "top": [{ "title": "The main button does nothing", "severity": "critical" }, … ]
  },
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
    "technical": [{ "title": "Text contrast", "area": "accessibility", "result": "warning", "detail": "…" }],
    "what_stops_people": {           // websites only, not part of the score
      "from": "buying",              // or signing up, getting in touch, going further
      "visitors_counted": 9, "site_not_for_them": 1, "nothing_against_it": 2,
      "reasons": [{ "reason": "Shipping costs only show at the last step", "visitors": 4, "said": [{ "visitor": "…", "words": "…", "page": "Basket" }] }]
    },
    "promises": {                    // what visitors expected at the first screen, and found
      "visitors_counted": 10, "kept": 6, "partly": 1, "broken": 2, "never_checked": 1,
      "not_as_expected": [{ "visitor": "…", "expected": "Free delivery", "found": "Shipping costs $8", "page": "Basket", "kept": "no" }]
    }
  }
}`}</Code>
          <P>When a website’s own firewall or shop keeps climbOS out, the test fails with <C>"failure_code": "site_refused"</C> in its <C>result</C>, the address in <C>refused_at</C> and a sentence for people in <C>failure</C>. Starting it again changes nothing until <a href="#access" className={link}>whoever runs the site</a> lets climbOS in.</P>
          <P>A website test also has what keeps people from going on, by how many said it, and what they expected at the first screen but didn’t find. Neither counts toward the score, and older tests don’t have them.</P>
          <Code label="What stops people, and what they expected">{shown(STOPS_EXAMPLE)}</Code>
          <P>Visitors are simulations. Show your own readers that too: they find problems well and predict sales badly.</P>
        </Section>

        <Section id="problems" title="Problems and retests">
          <P>climbOS recognizes a problem when a later test of the same website sees it again, so each one has a history. This is for website tests.</P>
          <Table head={["Request", "Does"]} rows={[
            [<C key="a">GET /problems</C>, <>Lists problems, open and fixed. Add <C>?website=example.com</C> for one site. Each has the <C>latest_test</C> that saw it and its <C>finding</C> in that test</>],
            [<C key="a">POST /problems</C>, <>Marks one as fixed or open again: <C>{"{ \"id\": \"…\", \"fixed\": true }"}</C>. It opens by itself if a later test still sees it</>],
            [<C key="a">POST /tests/:id/retest</C>, <>Starts a small test that looks at one problem only: <C>{"{ \"finding\": \"…\" }"}</C>. Up to ten of the visitors who ran into it go back. For an email, a document or anything else, start a new test with the new version</>],
          ]} />
        </Section>

        <Section id="critics" title="Marketing critics">
          <P>Simulated specialists review a page, a text or a decision, and can compare it with rivals. Each answers alone, and then one recommendation is written from all of them. They are separate from tests and know nothing of your visitors.</P>
          <Code label="Starting a review">{`curl https://climbos.app/api/v1/reviews \\
  -H "Authorization: Bearer $CLIMBOS_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: pricing-page-7" \\
  -d '{ "url": "example.com/pricing", "background": "We sell to small gyms" }'`}</Code>
          <Table head={["Field", "Meaning"]} rows={[
            [<><C>url</C>, <C>text</C> or <C>question</C></>, <>What to review. Send exactly one: a public page, up to 20,000 characters of text, or a question of up to 500</>],
            [<C key="a">pages</C>, <>With a <C>url</C>: up to four more pages of the same website, as a list of addresses</>],
            [<C key="a">leads_to</C>, <>With a <C>text</C>: the page that an ad, an email or a post sends people to</>],
            [<C key="a">rivals</C>, "Up to three pages of rivals to compare with. climbOS reads each once, and leaves out a website whose robots.txt asks it to stay away"],
            [<C key="a">form</C>, <>What a <C>text</C> is: <C>email</C>, <C>ad</C>, <C>post</C> or <C>other</C> (the default)</>],
            [<C key="a">critics</C>, <>Two to six ids from <C>GET /critics</C>, your team’s own critics included. Without them, climbOS picks four that fit</>],
            [<C key="a">follows</C>, <>The id of a finished review of the same thing. The new one then says what was fixed, what is still there and what is new. The critics are told what was marked <C>not_for_us</C>, and a point about the same words, or with the same title or advice, is left out</>],
            [<C key="a">background</C>, "What the critics should know, up to 2,000 characters. Shared reviews don’t show it"],
            [<C key="a">project</C>, "For a text or a question: the project it belongs to, by name or id. A new name makes a new project. A page belongs to its website"],
            [<C key="a">use_brief</C>, <><C>false</C> leaves out the project’s business brief, which critics otherwise read</>],
            [<C key="a">estimate_only</C>, <><C>true</C> starts nothing and returns <C>credits</C>, what it would likely take, and <C>up_to</C>, for when critics disagree and answer each other. More pages and rivals take more</>],
          ]} />
          <P>You get <C>202</C> and the review’s <C>id</C> at once. It takes two or three minutes, so ask for it again until its <C>status</C> is <C>finished</C> or <C>stopped</C>. The same <C>Idempotency-Key</C>, up to 200 characters, returns the same review until you delete it. If that review had stopped, it goes on.</P>
          <Code label="The result of a finished review, shortened">{`{ "id": "…", "status": "finished", "used_brief": true,
  "result": {
    "do_first": "Say in the headline who it is for",
    "why": "…",
    "then": ["Show the price sooner"],
    "disagreements": [{ "about": "When to show the price",
      "sides": [{ "critic": "offer", "says": "Right away" },
                { "critic": "brand", "says": "After the story" }],
      "settled_by": "Show both to five customers",
      "replies": [{ "critic": "offer", "changed_mind": true, "says": "…" }] }],
    "agree": [{ "what": "…", "critics": ["copy", "offer"] }],
    "watch": "…",
    "critics": [{ "id": "copy", "name": "Copy", "person": "Tess Moreau", "verdict": "…",
      "would_change_first": "…",
      "points": [{ "number": 1, "kind": "change", "title": "…", "why": "…",
        "do": "…", "effort": "day", "mark": "done", "quote": "Innovative solutions", "screen": null,
        "where": "https://example.com/pricing",
        "against": { "rival": "https://rival.example/", "quote": "…" } }] }] },
  "changes": { "all": 9, "done": 2, "later": 1, "not_for_us": 0 },
  "marks": [{ "critic": "copy", "point": 1, "mark": "done", "note": "Live since Monday", "at": "…" }],
  "questions": [{ "critic": "copy", "point": 1, "question": "…", "answer": "…" }],
  "compared": { "with": "…",
    "points": [{ "critic": "copy", "point": 2, "title": "…", "now": "still_there",
      "words_now": "…", "same_as": { "critic": "copy", "point": 1 } }],
    "new": [{ "critic": "offer", "point": 3 }] },
  "more": { "status": "finished", "missing": [], "stopped_because": null } }`}</Code>
          <P><C>where</C> is the page a point is about, when you sent several. <C>against</C> has a rival’s own words when a critic compares: they are that rival’s claim, and climbOS only checked that they stand on its page. Both are <C>null</C> otherwise. A page that couldn’t be read doesn’t stop the review. You find it under <C>not_read</C> with the reason. Reviews of pictures can be read here and started in the app.</P>
          <P><C>effort</C> is the critic’s guess: an <C>hour</C>, a <C>day</C> or a <C>week</C>. In <C>compared</C>, each point of the earlier review is <C>fixed</C>, <C>still_there</C> or <C>cannot_tell</C>, and one that is still there has words of the page as it is now. Replies and the comparison come a little after the advice. Until then <C>more.status</C> is <C>running</C>. If it says <C>stopped</C>, a retry asks only for what is missing. Older reviews have none of this, and the fields are empty or <C>null</C>.</P>
          <Table head={["Request", "Does"]} rows={[
            [<C key="a">GET /critics</C>, "Lists the critics and what each looks at, with those your team made"],
            [<C key="a">GET /reviews</C>, <>Lists reviews, newest first. <C>limit</C> goes up to 100. Add <C>?project=example.com</C> for one project</>],
            [<C key="a">GET /reviews/:id</C>, "Progress, and the result once it has finished"],
            [<C key="a">POST /reviews/:id/retry</C>, <>Goes on with one that stopped, asking only the critics who are missing. <C>{"{ \"without_missing\": true }"}</C> finishes with those who answered</>],
            [<C key="a">POST /reviews/:id/marks</C>, <>Marks a change: <C>{"{ \"critic\": \"copy\", \"point\": 1, \"mark\": \"done\" }"}</C>. Use <C>done</C>, <C>later</C>, <C>not_for_us</C>, or <C>null</C> to open it again. A <C>note</C> may have 500 characters</>],
            [<C key="a">POST /reviews/:id/questions</C>, <>Asks a critic who sat, and waits for the <C>answer</C>: <C>{"{ \"critic\": \"copy\", \"question\": \"…\" }"}</C>, with <C>point</C> if it is about one. Up to 30 a review, for a few credits each. Send an <C>Idempotency-Key</C> to pay once</>],
            [<C key="a">GET /reviews/:id/report</C>, <>The review as a page, or as a PDF with <C>?format=pdf</C></>],
            [<><C>POST</C> or <C>DELETE /reviews/:id/share</C></>, "Makes a public link, or turns it off"],
            [<C key="a">DELETE /reviews/:id</C>, "Deletes the review for good"],
          ]} />
          <P>A project’s <strong className="font-medium">business brief</strong> says what you sell, to whom and why. Critics read it as your word, not as proof. Its part <C>rules</C> holds what you always or never do. Critics are told to keep to it, and climbOS drops advice that goes against a plain ban, such as “We never discount”. A draft never fills it in.</P>
          <Table head={["Request", "Does"]} rows={[
            [<C key="a">GET /briefs</C>, "Lists the projects that have one"],
            [<C key="a">GET /briefs/example.com</C>, "Every part, the page a drafted line came from, and what the website now says beside your own lines"],
            [<C key="a">POST /briefs/example.com</C>, <>Replaces the parts you send: <C>{"{ \"parts\": { \"sells\": \"…\" } }"}</C>, up to 600 characters each</>],
            [<C key="a">POST /briefs/example.com/draft</C>, <>Drafts it from up to five pages of the website. Read the brief again until <C>drafting</C> is <C>false</C>. Takes <C>estimate_only</C> too</>],
          ]} />
          <P>The critics are simulations. Their advice is opinion, not a forecast, so say that wherever you show it.</P>
        </Section>

        <Section id="desk" title="Desk tools">
          <P>Small tools that each answer one thing. They know nothing of your tests or your visitors. Say which one you want in <C>tool</C>. <C>voice</C> reads what customers wrote and says what comes back again and again, with their own words. <C>copy</C> improves a text or the words of a web page, as changes to take or leave. <C>search</C> reads up to five pages of a website and says what keeps search engines and AI assistants out, and which questions of buyers it leaves open.</P>
          <Code label="Reading what customers wrote">{`curl https://climbos.app/api/v1/works \\
  -H "Authorization: Bearer $CLIMBOS_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: reviews-march" \\
  -d '{ "tool": "voice", "source": "reviews",
        "text": "The zip broke.\\n\\nWarm and light." }'`}</Code>
          <Table head={["Field", "Meaning"]} rows={[
            [<C key="a">tool</C>, <><C>voice</C>, <C>copy</C> or <C>search</C></>],
            [<C key="a">text</C>, "For voice: what customers wrote, up to 60,000 characters: the rows of a CSV, or an empty line between one person and the next. Columns that say who wrote and when aren’t read, and email addresses, phone numbers and links are taken out before anything is kept. Names inside a sentence can stay, so remove those first. For copy: the text to improve, up to 20,000 characters, an email with its subject line first"],
            [<C key="a">source</C>, <>For voice: <C>reviews</C>, <C>survey</C>, <C>support</C>, <C>calls</C> or <C>mixed</C> (the default)</>],
            [<C key="a">url</C>, <>For search, the website’s address. For copy, in place of <C>text</C>: one public page, which climbOS opens once to read its words. Either belongs to its website, so it takes no <C>project</C></>],
            [<C key="a">form</C>, <>For copy: <C>email</C>, <C>ad</C>, <C>post</C>, <C>page</C> or <C>other</C> (the default)</>],
            [<C key="a">goal</C>, "For copy, and needed there: what the text should achieve, up to 500 characters"],
            [<C key="a">tone</C>, "For copy: the tone it should have, up to 200 characters. Left out, it keeps its own"],
            [<C key="a">use_brief</C>, <>For copy and search: <C>false</C> leaves out the project’s business brief, which new words may otherwise take facts from. voice never reads it</>],
            [<C key="a">project</C>, "The project it belongs to, by name or id. A new name makes a new project"],
            [<C key="a">estimate_only</C>, <><C>true</C> starts nothing and returns the credits it would likely take</>],
          ]} />
          <P>You get <C>202</C> and an <C>id</C> at once. It takes a minute or two, so ask for it again until its <C>status</C> is <C>finished</C> or <C>stopped</C>. The same <C>Idempotency-Key</C> returns the same result until you delete it.</P>
          <Code label="A finished result, shortened">{`{ "id": "…", "tool": "voice", "status": "finished",
  "result": {
    "voices": 42, "small_sample": false,
    "do_first": "Fix the zip", "why": "…", "then": ["…"],
    "themes": [{ "kind": "struggles",   // loves, struggles, wishes,
                                        // doubts, buys
      "title": "The zip fails", "says": "…",
      "voices": 9, "quotes": ["The zip broke"] }],
    "customer_words": [{ "words": "…", "means": "…", "voices": 4 }],
    "safe_to_say": [{ "line": "…", "quote": "…" }],
    "not_safe_to_say": [{ "line": "…", "why": "…" }] } }`}</Code>
          <Code label="Improving an email">{`curl https://climbos.app/api/v1/works \\
  -H "Authorization: Bearer $CLIMBOS_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "tool": "copy", "form": "email",
        "goal": "Get people to book a call",
        "text": "Subject: News\\n\\nWe offer solutions." }'`}</Code>
          <Code label="What comes back, shortened">{`{ "id": "…", "tool": "copy", "status": "finished", "used_brief": true,
  "result": {
    "do_first": "Say what you make", "why": "…", "verdict": "…",
    "changes": [{ "title": "Say what you make",
      "now": "We offer solutions.",   // stands in your text once
      "new": "We make jackets.",      // empty: take the words out
      "why": "…", "taken": null }],   // true or false once decided
    "first_lines": { "now": "News", "options": ["…"], "chosen": null },
    "keep": [{ "quote": "…", "why": "…" }], "left_out": 0 } }`}</Code>
          <P>To use a change, replace <C>now</C> with <C>new</C> in your text. No two changes overlap, so any of them can go in, in any order. Figures, prices and links in new words come from your text or the business brief. Read each change before you use it all the same. <C>left_out</C> counts those that didn’t hold up. When none did, <C>changes</C> is empty and <C>why</C> says so.</P>
          <Code label="A finished search check, shortened">{`{ "id": "…", "tool": "search", "status": "finished",
  "result": {
    "url": "https://example.com", "pages": ["https://example.com/"],
    "partly_read": [],              // long pages: url, characters
    "not_read_because": null,       // why, when the site refused
    "do_first": "…", "why": "…", "then": ["…"],
    "checks": [{ "id": "noindex",
      "result": "fail",             // pass, fail, warning,
                                    // not_checked
      "title": "…", "seen": "…", "fix": "…", "examples": ["…"] }],
    "questions": [{ "question": "…", "answered": false,
      "page": "https://example.com/", "quote": null,
      "suggested_text": "…", "only_you_know": "…" }] } }`}</Code>
          <Table head={["Request", "Does"]} rows={[
            [<C key="a">GET /works?tool=voice</C>, <>Lists what this tool made, newest first. <C>limit</C> goes up to 100, and <C>project</C> keeps to one project. Without <C>tool</C> the same address lists the works prepared for tests</>],
            [<C key="a">GET /works/:id</C>, "Progress, and the result once it has finished. The whole text you sent never comes back"],
            [<C key="a">POST /works/:id/retry</C>, "Tries one that stopped once more"],
            [<C key="a">GET /works/:id/report</C>, <>The result as a page, or as a PDF with <C>?format=pdf</C></>],
            [<><C>POST</C> or <C>DELETE /works/:id/share</C></>, "Makes a public link, or turns it off"],
            [<C key="a">DELETE /works/:id</C>, "Deletes it for good"],
          ]} />
          <P>Counts of <C>voice</C> are voices in the text you sent. They can’t show how common something is among all customers, so don’t turn them into shares.</P>
          <P>A search check has no score. <C>questions</C> is <C>null</C> when the pages couldn’t be read. Of a page longer than 20,000 characters only that much is read. It then stands in <C>partly_read</C>, and a question without an answer has <C>may_stand_further_down</C>. Nobody can promise a place in search results or an answer by an assistant, so don’t promise one because of it.</P>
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
            [<C key="a">POST /tests/:id/share</C>, <><C>{"{ \"url\": \"…\", \"password\": false, \"last_day\": null, \"downloads\": false }"}</C>, a link anyone can open. It uses your own domain if you have set one up. A password, a last day and downloads are set in climbOS, and the answer says whether they are on</>],
            [<C key="a">DELETE /tests/:id/share</C>, "Turns the link off"],
            [<C key="a">GET /branding</C>, "The branding these carry, or null"],
            [<C key="a">GET /visitor-sets</C>, "Your team’s own visitors"],
          ]} />
          <P>Once your team has branding, reports carry your logo, fonts, colors and name and don’t mention climbOS. Share links start with climbos.app until you add your own domain. Set both up in <Link className={link} href="/app/settings/branding">Settings, Branding</Link>.</P>
        </Section>

        <Section id="errors" title="Errors and limits">
          <Code label="An error">{`HTTP/1.1 402 Payment Required

{ "error": { "code": "credit", "message": "…" } }`}</Code>
          <Table head={["Status", "Meaning"]} rows={[
            ["400", "Something in the request can’t be used. The message says what"], ["401", "The key is missing, wrong or turned off"], ["402", "Not enough credits, or climbOS has reached its own limit for the month"],
            ["403", "The key doesn’t have that permission, or the team is suspended"], ["404", "Not found"], ["409", "Already taken, already done or still being done"],
            ["429", <>Too many requests. Wait for the number of seconds in <C>Retry-After</C></>], ["500, 503", "A problem on our side. Try again"],
          ]} />
          <P>Each key may make 120 requests a minute. A team can have 2 tests running in the cloud, 20 waiting and 100 a day.</P>
        </Section>

        <Section id="access" title="Sites that turn climbOS away">
          <P>Some firewalls and shops show automated visits a check for robots. climbOS doesn’t get around one. Whoever runs the website can make a key that lets its visits in, and an owner or admin of the team puts it in climbOS: open the website’s project, then <strong className="font-medium">Site access</strong> in its menu.</P>
          <Table head={["The site runs on", "The key"]} rows={[
            ["Shopify", <>A signature from the store’s admin: Online Store, Preferences, Crawler access, Create signature. It lasts up to 90 days and can’t be renewed. See <a className={link} href="https://help.shopify.com/en/manual/promoting-marketing/seo/crawling-your-store">Shopify’s guide</a></>],
            ["Cloudflare", <>A header that climbOS makes up, in a custom rule with the action Skip. Bot Fight Mode on the free plan can’t be skipped. See <a className={link} href="https://developers.cloudflare.com/waf/custom-rules/skip/">Cloudflare’s guide</a></>],
            ["Vercel", <>The same header, in a firewall rule with the action Bypass. See <a className={link} href="https://vercel.com/docs/vercel-firewall/vercel-waf/custom-rules">Vercel’s guide</a></>],
          ]} />
          <P>A key works for one address and is sent to that one only, over https. It is kept encrypted, and neither the app nor the API ever shows it again.</P>
        </Section>

        <Section id="webhooks" title="Webhooks">
          <P>Add an address in Settings and choose the events: <C>run.finished</C>, <C>run.paused</C>, <C>run.failed</C> and <C>grade.dropped</C>, which is sent when a scheduled test gets a lower grade than the one before. climbOS sends a POST each time. If your server doesn’t answer with a 2xx status, it tries again for about seven hours.</P>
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

        <Section id="requests" title="Audit requests">
          <P>Visitors of your own website ask for an audit, climbOS runs it, and the report goes back to them in your name. Connect your website under Audit requests in climbOS. It gets a key that can only hand in requests, and settings for what runs, who says yes, what the visitor gets and what it may cost in a month.</P>
          <P>A website can also connect without a key. Send an owner or admin through <a href="#oauth" className={link}>Connect and Allow</a> with <C>scope=requests:write</C>, and use the access token where a key stands below. The connection is made when you swap the code. If the same app connects again, it gets its settings and requests back.</P>
          <P>Keep the key on your server. The page on your website calls your server, and your server calls climbOS.</P>
          <Table head={["Call", "What it does"]} rows={[
            [<C key="a">GET /requests/options</C>, <>What may be asked for, what each type needs in <C>url</C> or <C>subject</C>, and what to ask the person for. With <C>?files=true</C> also what a file can be used for, and the types that need one</>],
            [<C key="a">POST /requests/files</C>, <>Gives an address for one file: send its <C>name</C>, <C>type</C> and <C>size</C> in bytes</>],
            [<C key="a">POST /requests</C>, <>Hands one in. Send an <C>Idempotency-Key</C> of your own, so a second press makes no second audit</>],
            [<C key="a">GET /requests/:id</C>, <>Where it stands, and its results once it is ready</>],
            [<C key="a">GET /requests/:id/report</C>, <>The PDF, or <C>?format=html</C>. Only when visitors get the whole report as a file</>],
            [<C key="a">POST /requests/webhook</C>, <>Sets this connection’s own webhook to the <C>url</C> you send, and answers with its signing <C>secret</C>, which is shown only then. Calling again replaces both. It hears of this connection’s requests only</>],
            [<C key="a">DELETE /requests/webhook</C>, "Takes that webhook away"],
          ]} />
          <Code label="Asking for an audit">{`curl https://climbos.app/api/v1/requests \\
  -H "Authorization: Bearer cos_live_…" \\
  -H "Idempotency-Key: form-8f1c" \\
  -H "Content-Type: application/json" \\
  -d '{ "url": "shop.com", "email": "sam@shop.com", "name": "Sam", "may_test": true, "visitor_ip": "203.0.113.9" }'`}</Code>
          <Code label="The answer">{`{
  "id": "req_…",
  "state": "confirm_email",
  "says": "We sent you an email. Press the link in it, and your audit starts.",
  "report_url": null
}`}</Code>
          <P>Show the person the sentence in <C>says</C>. <C>may_test</C> is true once they said that the website is theirs, or that they may have it tested. <C>visitor_ip</C> is the person’s own address, so one person can’t ask for many.</P>
          <P>For a report in another language, add <C>language</C> with one of the ids that the options list under <C>languages</C>, such as <C>de</C>. What it takes counts toward the request’s limit and the month’s. The report, its PDF and the texts in <C>checks</C> and <C>result</C> come in that language. Once it is ready, <C>report_language</C> says what it came in: <C>en</C> if the translation didn’t work. Emails that climbOS sends stay in English and link to the translated report.</P>
          <P>A deck, a document, pictures or an email file take two more steps. First ask for an address for each file:</P>
          <Code label="Sending a file">{`curl https://climbos.app/api/v1/requests/files \\
  -H "Authorization: Bearer cos_live_…" \\
  -d '{ "name": "deck.pdf", "type": "application/pdf", "size": 482113 }'

{ "id": "file_…", "upload_url": "https://…", "method": "PUT", "expires_at": "…" }

curl -X PUT --data-binary @deck.pdf "https://…"`}</Code>
          <P>Then name the ids in <C>subject.files</C>, such as <C>{`{ "type": "deck", "title": "Our deck", "files": ["file_…"] }`}</C>. An address takes that one file, once, within an hour, and the page on your website may send to it. A file can be 15 MB: PDF, PowerPoint, Word, PNG, JPEG, WebP, GIF, or an email as .eml or .html. It works for one request of the same connection, handed in within a day. We delete a file nobody used after a day, and any other 30 days after its audit.</P>
          <P>The states are <C>confirm_email</C>, <C>waiting_for_approval</C>, <C>checking</C>, <C>testing</C>, <C>ready</C>, <C>refused</C> and <C>failed</C>. These webhooks tell your server about each change, with the person’s details, so it can write to them:</P>
          <Table head={["Event", "When, and what it carries"]} rows={[
            [<C key="a">request.confirm</C>, <>Send the person <C>confirm_url</C>. The audit starts when they press the button on that page. It is never in an answer, so nobody else can press it</>],
            [<C key="a">request.checked</C>, <>The technical checks are in, under <C>checks</C>, while the visitors still visit</>],
            [<C key="a">request.ready</C>, <>The main problems under <C>result</C>, <C>report_url</C>, and <C>pdf</C> when there is a file to fetch</>],
            [<C key="a">request.failed</C>, "It didn’t work. Your team is told why in climbOS"],
          ]} />
          <P>If you would rather not send emails yourself, choose climbOS, in your name, in the connection’s settings. People’s details are deleted after 90 days.</P>
          <P>An AI chat on your website can do the same over MCP. Give it <C>https://climbos.app/api/mcp</C> with the connection’s key as the bearer token. It then has four tools: <C>audit_options</C>, <C>audit_file</C>, <C>request_audit</C> and <C>get_audit</C>.</P>
        </Section>

        <Section id="mcp" title="Chat apps (MCP)">
          <P>Add this address to a chat app that supports remote MCP connections. It opens climbOS for you to sign in and choose a team.</P>
          <Code label="The MCP address">https://climbos.app/api/mcp</Code>
          <P>The app can start, read, pause and end tests, compare two sites, ask visitors questions, follow problems and retest them, list your visitor sets, check your credits and make a report link. It can also ask the marketing critics, read their reviews, and read or write business briefs. The desk tools are there as <C>start_work</C>, <C>get_work</C> and <C>list_works</C>. It’s told to ask you before it starts a test or a review, raises a limit or shares a report. Disconnect it in Settings whenever you like. You can also send an API key as the bearer token.</P>
        </Section>

        <Section id="oauth" title="Let your users connect">
          <P>To use climbOS for someone who has their own team, send them through OAuth 2.1 with PKCE instead of asking for a key. The details are published at <C>/.well-known/oauth-authorization-server</C>.</P>
          <Table head={["Step", "Address"]} rows={[["Register your app once", <C key="a">POST /oauth/register</C>], ["Send the person to sign in and agree", <C key="a">GET /connect</C>], ["Swap the code, or refresh", <C key="a">POST /oauth/token</C>], ["Give the access back", <C key="a">POST /oauth/revoke</C>]]} />
          <P>Access tokens last an hour and refresh tokens 60 days. Each refresh gives you a new one of both. <C>GET /me</C> says which team the person chose, by <C>id</C> and <C>name</C>, and what your app may do there.</P>
          <P>Ask for what you need in <C>scope</C>: <C>runs:read</C>, <C>runs:write</C> and <C>branding:read</C> work with a team’s tests, and you get all three if you name none. <C>requests:write</C> is for <a href="#requests" className={link}>audit requests</a>. It always stands alone, only an owner or admin can allow it, and <C>GET /me</C> doesn’t work with it.</P>
        </Section>

      </div>
    </div>
  );
}
