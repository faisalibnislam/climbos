"use client";
// For climbOS staff: a console of its own, always dark, with its pages in groups on the left. The backend checks every call; this only shows up for them.
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { credits, limitSaid } from "@/lib/format";
import { Button, Card, cx, Empty, Field, FRAME, Icon, type IconName, Notice, NumberField, Pad, Row, Search, Select, Sheet, Switch, Waiting } from "@/ui/kit";
import { Logo } from "@/ui/logo";
import { Activity } from "./admin-activity";
import { AdminConnections } from "./admin-connections";
import { AdminCritics } from "./admin-critics";
import { Doors } from "./admin-doors";
import { Invites, OWNER_GRANT_MOST, STAFF_GRANT_MOST } from "./admin-invites";
import { Account, Listening } from "./admin-keys";
import { ModelAgreement, Models } from "./admin-models";
import { Money } from "./admin-money";
import { AdminOverview } from "./admin-overview";
import { Prices } from "./admin-prices";
import { Lists, TeamPage, type Team } from "./admin-teams";
import { AdminTests } from "./admin-tests";
import { roleName, useApp } from "./app";
export { Listening } from "./admin-keys";
export { ModelAgreement } from "./admin-models";
export { teamFor } from "./admin-invites";

const PAGES = {
  overview: { title: "Overview", icon: "inbox", says: "What needs you, what it costs and what is running" },
  teams: { title: "Teams", icon: "users", says: "Every team, what it has left and who pays for its tests" },
  people: { title: "People", icon: "user", says: "Everyone with an account" },
  invites: { title: "Invitations", icon: "envelope", says: "Who asked, who was invited, and whether anyone may sign up" },
  money: { title: "Revenue and cost", icon: "circle-dollar", says: "What came in, what it cost and what is left", owner: true },
  prices: { title: "Prices", icon: "credit-card", says: "What customers pay is what a test costs climbOS, plus your profit", owner: true },
  models: { title: "Models and jobs", icon: "sparkles", says: "Which model does what, and what each costs", owner: true },
  keys: { title: "Keys and limits", icon: "key", says: "climbOS’s keys at Anthropic and Google, and where they stop", owner: true },
  critics: { title: "Critics", icon: "bullhorn", says: "Whose points teams act on, in numbers over all teams", owner: true },
  tests: { title: "Tests", icon: "play", says: "What every team’s tests are doing" },
  connections: { title: "Connections", icon: "plug", says: "Which accounts teams can connect" },
  developers: { title: "Access", icon: "code", says: "Who may use the API, the MCP server and each tool" },
  activity: { title: "Activity log", icon: "clock", says: "What was changed, and by whom" },
} satisfies Record<string, { title: string; icon: IconName; says: string; owner?: boolean }>;
export type AdminPage = keyof typeof PAGES;
const GROUPS: { title?: string; pages: AdminPage[] }[] = [{ pages: ["overview"] }, { title: "Customers", pages: ["teams", "people", "invites"] }, { title: "Money", pages: ["money", "prices"] }, { title: "AI", pages: ["models", "keys", "critics"] }, { title: "System", pages: ["tests", "connections", "developers", "activity"] }];
const isPage = (x: string | null): x is AdminPage => x !== null && Object.hasOwn(PAGES, x);

export function Admin() {
  const { me } = useApp(), q = useSearchParams(), [typed, setTyped] = useState(""), [text, setText] = useState("");
  const { data: o } = useData("admin.overview", me.staff ? {} : null, 15_000), { data: account } = useData("models.account", me.platformOwner ? {} : null), { data: asked } = useData("requests.list", me.staff ? {} : null, 60_000), { data: needs } = useData("admin.needs", me.staff ? {} : null, 30_000);
  const [credit, setCredit] = useState<Team | null>(null), [access, setAccess] = useState<Team | null>(null);
  useEffect(() => { const t = setTimeout(() => setText(typed.trim()), 300); return () => clearTimeout(t); }, [typed]);
  if (!me.staff) return <Empty fill icon="lock" title="Nothing here" />;
  // What only the platform owner may see isn't in anybody else's menu, and an address of it opens the first page.
  const may = (p: AdminPage) => !("owner" in PAGES[p]) || me.platformOwner, wanted = q.get("page"), page: AdminPage = isPage(wanted) && may(wanted) ? wanted : "overview", team = page === "teams" ? q.get("team") : null;
  const go = (to: AdminPage, id?: string) => { setTyped(""); setText(""); const p = new URLSearchParams(to === "overview" ? {} : { page: to }); if (id) p.set("team", id); history.pushState(null, "", `${location.pathname}${p.size ? `?${p}` : ""}`); }, open = (id: string) => go("teams", id);
  const groups = GROUPS.map((g) => ({ ...g, pages: g.pages.filter(may) })).filter((g) => g.pages.length), counts: Partial<Record<AdminPage, number>> = { overview: needs?.length, invites: asked?.length, tests: o ? o.running + o.queued : undefined };
  const finds = typed.trim() !== "", search = <Search value={typed} onChange={setTyped} placeholder="Find a team or person" />;
  const content: Record<AdminPage, () => ReactNode> = {
    overview: () => <><NoKey account={account} go={go} /><AdminOverview onTeam={open} go={go} />{o && <p className="sr-only">{`${o.running} tests running, ${o.queued} waiting${o.more ? ", and more" : ""}`}</p>}</>,
    teams: () => (team ? <TeamPage id={team} onBack={() => go("teams")} onCredits={setCredit} onLocalMcp={setAccess} /> : <Lists what="teams" text="" waiting={false} onOpen={open} />),
    people: () => <Lists what="people" text="" waiting={false} onOpen={open} />, invites: () => <Invites />, money: () => <Money onTeam={open} head={<Head title={PAGES.money.title} says={PAGES.money.says} />} />, prices: () => <Prices />,
    models: () => <><Models spent={o?.money?.jobs} /><ModelAgreement /></>, keys: () => <><Account /><Listening /></>, critics: () => <AdminCritics />, tests: () => <AdminTests onTeam={open} />, connections: () => <AdminConnections />, developers: () => <Doors />, activity: () => <Activity onTeam={open} />,
  };
  return (
    <>
      <div className="flex min-h-0 flex-1 bg-shell">
        <aside aria-label="Admin menu" className="hidden w-60 shrink-0 flex-col gap-3 px-3 pb-3 md:flex">
          <div className="flex items-center gap-2 px-2.5 pb-1 pt-5 in-data-mac:pt-11"><Logo size={18} /><Badge /></div>
          {search}
          <nav aria-label="Admin" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pt-1">
            {groups.map((g, n) => <div key={g.title ?? n} className="flex flex-col gap-0.5">{g.title && <h2 className="px-2.5 pb-1 text-meta font-semibold text-fg-2">{g.title}</h2>}{g.pages.map((p) => { const on = p === page && !finds, count = counts[p]; return (
              <button key={p} type="button" aria-current={on ? "page" : undefined} onClick={() => go(p)} className={cx("flex h-9 items-center gap-2.5 rounded-control px-2.5 text-left outline-offset-[-2px]", on ? "bg-press font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}><Icon name={PAGES[p].icon} size={14} /><span className="min-w-0 flex-1 truncate">{PAGES[p].title}</span>{count ? <span className="text-caption font-normal tabular-nums text-fg-2">{count}</span> : null}</button>
            ); })}</div>)}
          </nav>
          <Link href="/app" className="flex h-9 items-center gap-2.5 rounded-control border-t border-line-2 px-2.5 text-fg-2 hover:bg-hover hover:text-fg"><Icon name="chevron-left" size={12} />Back to climbOS</Link>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col md:py-2 md:pr-2">
          <header className="flex h-12 shrink-0 items-center gap-2 px-3 in-data-mac:pl-[84px] md:hidden"><Logo size={16} /><Badge /><Link href="/app" aria-label="Back to climbOS" className="ml-auto flex h-8 items-center gap-2 rounded-control border border-line-2 px-2.5 hover:bg-hover"><Icon name="chevron-left" size={12} />Back</Link></header>
          <main className="@container/page flex min-h-0 flex-1 flex-col overflow-hidden border-line-2 bg-surface max-md:border-t md:rounded-panel md:border">
            <div className="flex shrink-0 flex-wrap gap-2 border-b border-line-2 px-gutter py-2.5 md:hidden"><Select label="Page" className="min-w-0 flex-1 basis-40" value={page} options={groups.flatMap((g) => g.pages)} title={(p) => PAGES[p].title} onChange={(p) => go(p)} /><div className="min-w-0 flex-1 basis-40">{search}</div></div>
            <div key={`${page}${team}`} data-scroll className="min-h-0 flex-1 scroll-pb-20 overflow-y-auto px-gutter pb-28 pt-6"><div className={cx("mx-auto flex w-full flex-col gap-6", FRAME)}>
              {finds ? <><Head title="Search" says="Teams and people by name, email or a website they tested" /><Lists text={text} waiting={typed.trim() !== text} onOpen={open} /></> : <>{!team && page !== "money" && <Head title={PAGES[page].title} says={PAGES[page].says} />}{content[page]()}</>}
            </div></div>
          </main>
        </div>
      </div>
      {access && <MacAccess team={access} onClose={() => setAccess(null)} />}
      {credit && <Grant team={credit} most={me.platformOwner ? OWNER_GRANT_MOST : STAFF_GRANT_MOST} onClose={() => setCredit(null)} onDone={() => { setCredit(null); refresh("admin.search", "admin.page", "admin.team", "credits.balance"); }} />}
    </>
  );
}
const Badge = () => <span className="rounded-control bg-red px-1.5 py-0.5 text-meta font-semibold text-surface">Admin</span>;
const Head = ({ title, says }: { title: string; says: string }) => <div><h1 className="text-page-title">{title}</h1><p className="text-fg-2">{says}</p></div>;
function NoKey({ account, go }: { account: { key: unknown } | undefined; go: (to: AdminPage) => void }) {
  return account && !account.key ? <Notice tone="amber" text="Tests can’t run until you add climbOS’s Anthropic key."><button type="button" className="font-medium underline underline-offset-2" onClick={() => go("keys")}>Add it</button></Notice> : null;
}
function Grant({ team, most, onClose, onDone }: { team: Team; most: number; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(500), [takes, setTakes] = useState(false), [reason, setReason] = useState(""), { busy, error, act } = useAct();
  return (
    <Sheet open title={`Credits for ${team.name}`} onClose={onClose} onSubmit={() => void act(async () => { await call("admin.grant", { team: team.id, credits: takes ? -amount : amount, reason }); onDone(); })} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !reason.trim()}>{takes ? "Take" : "Give"} {limitSaid(amount / 100)}</Button></>}>
      <div className="flex flex-col gap-4"><p className="text-fg-2">The team has {credits(team.balance)}. It sees the reason. Up to {limitSaid(most / 100)} at once.</p><div className="flex items-center justify-between">Credits<NumberField label="Credits" min={1} max={most} value={amount} onChange={(n) => setAmount(Math.round(n))} /></div><div className="flex items-center justify-between">Take it back instead<Switch label="Take it back instead" on={takes} onChange={setTakes} /></div><Field label="Reason" placeholder="Reason" maxLength={200} value={reason} onChange={setReason} />{error && <Notice text={error} />}</div>
    </Sheet>
  );
}
const OVERRIDES = ["team", "on", "off"] as const;
type Override = (typeof OVERRIDES)[number];
const overrideOf = (v: boolean | null): Override => (v === null ? "team" : v ? "on" : "off");
/** Local MCP in one of the owner's own teams: a chat app on their Mac doing the AI work on its own plan. Mac app only, never on the website. */
function MacAccess({ team, onClose }: { team: Team; onClose: () => void }) {
  const [limit, setLimit] = useState(100), { data, error: failed } = useData("localMcp.adminOf", { team: team.id, limit }), { busy, error, act } = useAct();
  const set = (on: boolean | null, user?: string) => void act(async () => { await call("localMcp.adminSet", { team: team.id, on, ...(user ? { user: user as never } : {}) }); refresh("localMcp.adminOf", "localMcp.status"); });
  return (
    <Sheet open title={`Local MCP for ${team.name}`} onClose={onClose} footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      <div className="flex flex-col gap-4">
        {(error ?? failed?.message) && <Notice text={(error ?? failed?.message)!} />}
        {!data ? <Waiting text="Loading the team’s people" /> : <>
          <Card note="Everyone in your own teams has the Mac app, and nobody else. Changes ask you to confirm it’s you.">
            <Row title="Local MCP" note="A chat app on their Mac does the AI work, with no credits"><Switch label="Local MCP" on={data.localMcp} disabled={busy} onChange={(on) => set(on)} /></Row>
          </Card>
          <Card title="People">
            {data.people.map((p) => (
              <Row key={p.id} title={p.name || p.email} note={`${roleName[p.role]}. Local MCP ${p.has ? "on" : "off"}`}>
                <Select label={`Local MCP for ${p.email}`} className="w-40" disabled={busy} value={overrideOf(p.localMcp)} options={OVERRIDES} title={(o) => (o === "team" ? `Team setting (${data.localMcp ? "on" : "off"})` : o === "on" ? "On" : "Off")} onChange={(o) => set(o === "team" ? null : o === "on", p.id)} />
              </Row>
            ))}
            {data.more && <Pad><Button size="small" onClick={() => setLimit((n) => n + 100)}>Show more people</Button></Pad>}
          </Card>
        </>}
      </div>
    </Sheet>
  );
}
