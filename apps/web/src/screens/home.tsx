"use client";
// The top of Home: what needs you, worst first, each with the button that deals with it. The hill is a strip here; the work is the page.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { title, type Severity } from "@climbos/engine";
import { call, refresh, useAct, useData, whileRunning, type Answer } from "@/lib/call";
import { day, plural, when } from "@/lib/format";
import { needs, type Need } from "@/lib/needs";
import { fixText } from "@/lib/website-hill";
import { projectHref } from "@/lib/where";
import { hillButton, HillScene, HillText, HillTitle, rising } from "@/ui/hill";
import { Button, ButtonLink, Card, Copy, cx, Field, Icon, type IconName, Notice, Tag, textLink, Waiting } from "@/ui/kit";
import { blank, draft, spends, useApp } from "./app";
import { Columns, hrefOf, type Site, SiteRow, sortSites, useSort } from "./projects";
import { severity } from "./problems";

type Problem = Answer<"problems.list">[number];
const TONE = { red: "bg-red-soft text-red", amber: "bg-amber-soft text-amber", green: "bg-lime-soft text-sage", gray: "bg-hover text-fg-2" } as const;

/** One line of the headline: how much is open, and where. */
export function openWords(sites: Site[]): string {
  const ours = sites.filter((s) => !s.archived && !s.competitor), some = ours.filter((s) => s.problems > 0), n = some.reduce((x, s) => x + s.problems, 0);
  return n ? `${plural(n, "open problem")} on ${some.length === 1 ? some[0]!.host : plural(some.length, "website")}. The worst come first.` : "No open problems. A new test shows whether it stays that way.";
}

function Item({ icon, tone, name, href, where, tag, children, actions }: { icon: IconName; tone: keyof typeof TONE; name: string; href: string; where: ReactNode; tag?: ReactNode; children?: ReactNode; actions: ReactNode }) {
  return (
    <li className="flex gap-3.5 px-4 py-4 @max-[640px]/page:flex-col @max-[640px]/page:gap-3">
      <span aria-hidden className={cx("grid size-9 shrink-0 place-items-center rounded-control @max-[640px]/page:hidden", TONE[tone])}><Icon name={icon} size={16} /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1"><Link href={href} className="min-h-6 text-title hover:underline">{name}</Link>{tag}</div>
        <p className="text-meta text-fg-2">{where}</p>
        {children && <div className="mt-1.5 max-w-[72ch] text-pretty">{children}</div>}
      </div>
      <div className="flex shrink-0 flex-wrap items-start gap-2 @max-[640px]/page:[&>*]:h-11">{actions}</div>
    </li>
  );
}

function TestItem({ n, first }: { n: Exclude<Need<Site, Problem>, { kind: "problem" }>; first: boolean }) {
  const s = n.site, kind = first ? "primary" as const : undefined;
  if (n.kind === "down") return <Item icon="triangle-exclamation" tone="amber" name={`${s.host} dropped ${plural(n.by, "point")}`} href={projectHref(s.host)} where={`From ${Math.round(s.trend.at(-2)!)} to ${Math.round(s.trend.at(-1)!)} in the test of ${day(s.latest.date)}`} actions={<ButtonLink kind={kind} href={projectHref(s.host)}>See what changed</ButtonLink>} />;
  if (n.kind === "running") return <Item icon="users" tone="green" name={`People are on ${s.host}`} href={hrefOf(s)} where={`${s.latest.done} of ${s.latest.visitors} done`} actions={<ButtonLink kind={kind} href={hrefOf(s)}>Watch</ButtonLink>} />;
  if (n.kind === "waiting") return <Item icon="clock" tone="gray" name={`A test of ${s.host} is about to start`} href={hrefOf(s)} where={`Asked for ${when(s.latest.date)}`} actions={<ButtonLink kind={kind} href={hrefOf(s)}>Open the test</ButtonLink>} />;
  return <Item icon="clock" tone="amber" name={`A test of ${s.host} hasn’t started`} href={hrefOf(s)} where={`Waiting since ${when(s.latest.date)}`} actions={<ButtonLink kind={kind} href={hrefOf(s)}>See why</ButtonLink>} />;
}

function ProblemItem({ p, first, onFixed }: { p: Problem; first: boolean; onFixed: (p: Problem) => void }) {
  const { role } = useApp(), look = severity[p.severity as Severity] ?? severity.low;
  return (
    <Item icon={look.icon} tone={look.tone} name={p.title} href={`/app/tests/${p.run}?tab=findings#${p.finding}`} tag={<Tag text={title("severity", p.severity)} tone={look.tone} />}
      where={<><Link href={projectHref(p.host)} className="inline-flex min-h-6 items-center hover:underline">{p.host}</Link>{p.back ? ". Came back after it was fixed" : p.times > 1 ? `. Seen in ${p.times} tests` : ""}</>}
      actions={<>{p.fix && <Copy text={fixText(p)} label="Copy the fix" kind={first ? "primary" : undefined} />}{spends(role) && <Button icon="circle-check" onClick={() => onFixed(p)}>Mark as fixed</Button>}</>}>
      {p.fix && <p><span className="font-medium">Fix:</span> {p.fix}</p>}
    </Item>
  );
}

export function NeedsYou({ sites }: { sites: Site[] }) {
  const { team } = useApp(), { data, error } = useData("problems.list", { team }, 20_000), { busy, error: failed, act } = useAct(), [fixed, setFixed] = useState<Problem | null>(null);
  const list = data ? needs(sites, data) : [], open = sites.filter((s) => !s.archived && !s.competitor).reduce((n, s) => n + s.problems, 0), shown = list.filter((n) => n.kind === "problem").length;
  const mark = (p: Problem, on: boolean) => act(async () => { await call("problems.mark", { team, key: p.key, fixed: on }); setFixed(on ? p : null); refresh("problems.list", "projects.list"); });
  return (
    <section aria-label="What needs you">
      <HillScene slim label="Home" tops={rising(7, 0.94, 0.34)} words={<><HillTitle>What needs you</HillTitle><HillText>{openWords(sites)}</HillText></>} />
      <div className="mx-auto w-full max-w-[1080px] px-gutter pt-5">
        <div aria-live="polite">{fixed && <div className="mb-3"><Notice tone="sage" text={`“${fixed.title}” is marked as fixed.`}><Button size="small" kind="ghost" disabled={busy} onClick={() => void mark(fixed, false)}>Undo</Button></Notice></div>}</div>
        {failed && <div className="mb-3"><Notice text={failed} /></div>}
        {error && !data ? <Notice text={error.message} /> : !data ? <Waiting text="Looking for what needs you" />
          : !list.length ? <div className="flex items-center gap-3 rounded-card border border-line-2 bg-surface px-4 py-5"><span aria-hidden className={cx("grid size-9 shrink-0 place-items-center rounded-control", TONE.green)}><Icon name="check" size={16} /></span><div><p className="text-title">Nothing needs you right now</p><p className="text-meta text-fg-2">Stuck tests, dropped grades and open problems show here.</p></div></div>
          : <ul className="divide-y divide-line rounded-card border border-line-2 bg-surface">
              {list.map((n, i) => (n.kind === "problem" ? <ProblemItem key={n.problem.key} p={n.problem} first={i === 0} onFixed={(p) => void mark(p, true)} /> : <TestItem key={`${n.kind}${n.site.host}`} n={n} first={i === 0} />))}
            </ul>}
        {open > shown && <p className="pt-3"><Link href="/app/problems" className={cx(textLink, "font-medium")}>All {open} open problems</Link></p>}
      </div>
    </section>
  );
}

const ROWS = 8;
/** The page the app opens on. */
export function Home() {
  const { team } = useApp(), { data, error } = useData("projects.list", { team }, whileRunning), [sort] = useSort(), ours = sortSites((data ?? []).filter((s) => !s.archived), sort), more = ours.length - ROWS;
  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto">
      {error && !data ? <div className="p-gutter"><Notice text={error.message} /></div> : !data ? <div className="p-gutter"><Waiting text="Loading Home" /></div> : !data.length ? <FirstHill /> : <>
        <NeedsYou sites={data} />
        <div className="mx-auto w-full max-w-[1080px] px-gutter pb-28 pt-9">
          {ours.length ? <Card title="Your websites" action={<Link href="/app/projects" className={cx(textLink, "text-meta font-medium")}>{more > 0 ? `All ${ours.length} websites` : "Manage websites"}</Link>}>
            <div className="flex items-center gap-3 px-4 py-2 text-meta text-fg-2"><Columns /></div>
            {ours.slice(0, ROWS).map((s) => <SiteRow key={s.host} s={s} picked={false} />)}
          </Card> : <p className="text-fg-2">Every website is archived. <Link href="/app/projects" className={textLink}>Open Websites</Link> to bring one back.</p>}
        </div>
      </>}
    </div>
  );
}

/** Before the first test: the hill, and the one thing a test needs. */
export function FirstHill() {
  const { role } = useApp(), router = useRouter(), [address, setAddress] = useState(""), can = spends(role), tops = rising(4, 0.86, 0.5);
  const next = () => { draft.now = { ...blank(), address: address.trim() }; router.push("/app/new"); };
  return (
    <HillScene label="Start here" tall tops={tops} words={<>
      <HillTitle>{can ? "Which website should people visit first?" : "No tests yet"}</HillTitle>
      <HillText>{can ? "Simulated visitors look around, say what they think, and stop where it gets hard. You see where, why, and what to fix." : "When someone in your team tests a website, it stands here with its grade."}</HillText>
      {can && <form className="mt-5 flex max-w-[480px] gap-2 rounded-panel bg-white p-1.5 shadow-[0_10px_28px_rgb(23_31_19/0.14)]" onSubmit={(e) => { e.preventDefault(); next(); }}>
        <div className="min-w-0 flex-1"><Field focus label="Website" inputMode="url" placeholder="example.com" height="h-11" className="!border-0 !bg-white text-[16px] !text-[#171f13]" value={address} onChange={setAddress} autoCapitalize="none" spellCheck={false} /></div>
        <button type="submit" className={cx(hillButton, "bg-[#171f13] text-white hover:bg-[#2b3525]")}>Next<Icon name="arrow-right" size={13} /></button>
      </form>}
    </>} />
  );
}
