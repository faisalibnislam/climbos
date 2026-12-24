"use client";
// Smart search: Claude Haiku reads the question, climbOS looks through the team's tests, and Haiku picks the best matches.
// A search is charged once; the answer is kept for the session so going back doesn't pay again.
// In the Mac app, with local MCP, a chat app on the Mac can do both steps instead, for no credit.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { letter, title } from "@climbos/engine";
import { call, Problem, useData, type Answer } from "@/lib/call";
import { day, plural } from "@/lib/format";
import { Button, ButtonLink, Card, Empty, Field, Grade, Notice, PageHeader, Row, Scroll, Tag, Waiting, type IconName } from "@/ui/kit";
import { spends, useApp, VIEWER_NOTE } from "./app";
import { useMoreCredit } from "./more-credit";
import { projectHref, SiteIcon } from "./projects";
import { askHref } from "./find";
import { KeepSearch, KeptSearches } from "./search-saved";
import { ChatJob, queueChat, useChatChoice } from "./chat-app";
import { called } from "@/lib/called";

type Planned = Answer<"search.plan">;
type Ranked = Answer<"search.rank">;
type Kind = Ranked["picks"][number]["type"];
const GROUPS: { kind: Kind; title: string; icon: IconName }[] = [
  { kind: "reports", title: "Reports", icon: "globe" }, { kind: "findings", title: "Findings", icon: "circle-exclamation" },
  { kind: "visitors", title: "Visitors", icon: "users" }, { kind: "checks", title: "Technical checks", icon: "wrench" },
];
const plans = new Map<string, Promise<Planned>>(), ranks = new Map<string, Promise<Ranked>>(), jobs = new Map<string, Promise<string>>();
/** What a chat app's search job keeps: the same as the two steps on credit. */
type ChatFound = Ranked & { plan: Planned["plan"] };

/** What the first step understood, in short tags. */
function Understood({ plan }: { plan: Planned["plan"] }) {
  const tags = [
    ...(plan.types.length ? plan.types.map((t) => GROUPS.find((g) => g.kind === t)!.title) : ["Everything"]),
    ...plan.hosts, ...plan.terms.map((t) => `“${t}”`),
    ...(plan.minScore !== undefined ? [`Grade ${Math.round(plan.minScore)}+`] : []), ...(plan.maxScore !== undefined ? [`Grade up to ${Math.round(plan.maxScore)}`] : []),
    ...(plan.maxTechnical !== undefined ? [`Technical up to ${Math.round(plan.maxTechnical)}`] : []), ...plan.severities.map((s) => title("severity", s)), ...plan.leave.map((l) => `Left: ${title("leave", l).toLowerCase()}`),
    ...(plan.days ? [`Last ${plural(plan.days, "day")}`] : []),
  ];
  return <div className="flex flex-wrap items-center gap-1.5"><span className="text-meta text-fg-2">Looking in</span>{tags.map((t, n) => <Tag key={n} text={t} />)}</div>;
}

/** One match, with a mark when its site is a competitor's. */
export function PickRow({ p }: { p: Ranked["picks"][number] }) {
  return (
    <Row title={<span className="flex min-w-0 items-center gap-2"><Link href={p.href} className="min-w-0 font-medium hover:underline">{p.title}</Link>{p.competitor && <Tag text="Competitor" />}</span>} note={<><span className="block text-fg">{p.reason}</span><span className="block">{called(p)} · {day(p.date)}{p.detail ? ` · ${p.detail}` : ""}</span></>}>
      {p.type === "reports" && p.score !== null && <Grade letter={letter(p.score)} size={26} />}
    </Row>
  );
}

/** A question uses the team's credit, so viewers get the searches others kept. */
export function SearchPage({ q }: { q: string }) {
  return spends(useApp().role) ? <Asking q={q} /> : <><PageHeader title="Search" subtitle="Searches your team kept" /><Scroll><div className="flex flex-col gap-6"><Notice tone="amber" text={`${VIEWER_NOTE} Asking a question uses credits too.`} /><KeptSearches /></div></Scroll></>;
}
function Asking({ q }: { q: string }) {
  const { team } = useApp(), router = useRouter(), key = `${team} ${q}`, [again, setAgain] = useState(0), [typed, setTyped] = useState(q);
  const [plan, setPlan] = useState<Planned["plan"] | null>(null), [result, setResult] = useState<Ranked | null>(null), [problem, setProblem] = useState<Problem | null>(null);
  const { data: sites } = useData("projects.list", { team }), quick = q.length >= 2 ? (sites ?? []).filter((s) => called(s).toLowerCase().includes(q.toLowerCase())).slice(0, 6) : [];
  const { chat, picker, known } = useChatChoice("search"), [job, setJob] = useState<string | null>(null), jobKey = `${key} ${chat}`, credit = useMoreCredit(problem?.code === "credit");
  useEffect(() => setTyped(q), [q]);
  useEffect(() => {
    // In the Mac app the search waits until it's known who does it, so a search meant for the chat app never spends credit first.
    if (q.length < 2 || !known) return;
    let live = true;
    setPlan(null); setResult(null); setProblem(null); setJob(null);
    if (chat) {
      const queued = jobs.get(jobKey) ?? queueChat(team, chat, { kind: "search", query: q });
      jobs.set(jobKey, queued);
      queued.then((uuid) => { if (live) setJob(uuid); }, (e: unknown) => {
        jobs.delete(jobKey);
        if (live) setProblem(e instanceof Problem ? e : new Problem("server", "The search couldn’t be handed to the chat app. Try again."));
      });
      return () => { live = false; };
    }
    const planned = plans.get(key) ?? call("search.plan", { team, query: q });
    plans.set(key, planned);
    planned.then((p) => {
      if (live) setPlan(p.plan);
      const ranked = ranks.get(key) ?? call("search.rank", { team, query: q, act: p.act, plan: p.plan });
      ranks.set(key, ranked);
      return ranked;
    }).then((r) => { if (live) setResult(r); }, (e: unknown) => {
      plans.delete(key); ranks.delete(key);
      if (live) setProblem(e instanceof Problem ? e : new Problem("server", "The search didn’t work. Try again."));
    });
    return () => { live = false; };
  }, [key, team, q, again, chat, jobKey, known]);
  const retry = () => { plans.delete(key); ranks.delete(key); jobs.delete(jobKey); setAgain((n) => n + 1); };
  const finished = (j: { status: string; result: string | null; error: string | null }) => {
    if (j.status === "done" && j.result) { const found = JSON.parse(j.result) as ChatFound; setPlan(found.plan); setResult(found); return; }
    setJob(null); jobs.delete(jobKey);
    setProblem(new Problem("server", j.status === "cancelled" ? "Cancelled." : j.error ?? "The chat app couldn’t search."));
  };
  const choice = picker && <div className="flex items-center gap-3"><span className="text-meta text-fg-2">Done by</span>{picker}</div>;
  return (
    <>
      <PageHeader title="Search" subtitle="Ask about your reports, findings, visitors and technical checks">
        <form className="flex w-full gap-2 sm:w-96" onSubmit={(e) => { e.preventDefault(); if (typed.trim().length >= 2) router.push(askHref(typed)); }}>
          <Field label="Search" placeholder="Sites that failed technical checks" value={typed} onChange={setTyped} maxLength={300} />
          <Button kind="primary" type="submit" icon="sparkles" disabled={typed.trim().length < 2}>Ask</Button>
        </form>
      </PageHeader>
      <Scroll center={q.length < 2}>
        {q.length < 2 ? <Empty icon="sparkles" title="Ask about your tests" text={`Such as “visitors who left because of price” or “reports with broken links”. ${chat ? `${chat} searches for you, with no credit.` : "A search uses a little credit."}`}><div className="flex w-full max-w-[560px] flex-col gap-4 text-left">{choice}<KeptSearches /></div></Empty> : (
          <div className="flex flex-col gap-6">
            {choice}
            {quick.length > 0 && <Card title="Projects">{quick.map((s) => <Row key={s.host} title={<Link href={projectHref(s.host)} className="flex items-center gap-2.5 font-medium hover:underline"><SiteIcon site={s} size={22} />{called(s)}</Link>} note={`${plural(s.tests, "test")} · last tested ${day(s.latest.date)}`} />)}</Card>}
            {plan && <div className="flex flex-wrap items-center justify-between gap-3"><Understood plan={plan} />{result && <KeepSearch query={q} plan={plan} />}</div>}
            {problem ? (
              <Notice text={problem.code === "credit" && !credit.buys ? `${problem.message} ${credit.ask}.` : problem.message}>
                {problem.code === "credit" ? credit.buys && <ButtonLink size="small" href="/app/settings/credits">Buy credits</ButtonLink> : <Button size="small" onClick={retry}>Try again</Button>}
              </Notice>
            ) : job && !result ? <ChatJob uuid={job} done={finished} />
              : !result ? <Waiting text={plan ? "Searching your tests and picking the best matches" : "Understanding your question"} />
              : !result.picks.length ? <Empty icon="magnifying-glass" title="Nothing found" text={`${result.summary} climbOS looked through ${plural(result.scanned.reports, "report")} and ${plural(result.scanned.visits, "visit")}.`} />
              : <>
                  <p className="text-pretty">{result.summary}</p>
                  {GROUPS.filter((g) => result.picks.some((p) => p.type === g.kind)).map((g) => (
                    <Card key={g.kind} title={g.title}>
                      {result.picks.filter((p) => p.type === g.kind).map((p) => <PickRow key={p.id} p={p} />)}
                    </Card>
                  ))}
                  <p className="text-meta text-fg-2">Picked from {plural(result.considered, "possible match", "possible matches")} in {plural(result.scanned.reports, "recent report")} and {plural(result.scanned.visits, "visit")}.</p>
                </>}
          </div>
        )}
      </Scroll>
    </>
  );
}
