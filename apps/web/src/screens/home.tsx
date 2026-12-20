"use client";
// What needs someone today: a yes, a task, a meeting, and what is new.
import { letter } from "@climbos/engine";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { plural, when } from "@/lib/format";
import { Stat } from "@/ui/chart";
import { Button, ButtonLink, Card, cx, Empty, Icon, Menu, Notice, PageHeader, textLink, Waiting, type IconName } from "@/ui/kit";
import { usePeek } from "@/ui/peek";
import { Failed } from "@/ui/states";
import { undoable } from "@/ui/toast";
import { cash } from "@/lib/values";
import { useApp } from "./app";
import { PartIcon } from "./crm/history";
import { NewRecord } from "./crm/new";
import { RecordPeek } from "./crm/record-view";

type Data = Answer<"home.get">;
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone, time = (at: number) => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(at), far = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const ago = (at: number) => { const m = Math.round((at - Date.now()) / 60_000); return m > -60 ? far.format(Math.min(0, m), "minute") : m > -24 * 60 ? far.format(Math.round(m / 60), "hour") : far.format(Math.round(m / 1440), "day"); };
type Opens = "person" | "company" | "deal" | "task" | "note";

export function Home() {
  const { team } = useApp(), router = useRouter(), [z] = useState(zone), { data: h, error } = useData("home.get", { team, zone: z }, 30_000), { peek, open, close } = usePeek(), [makes, setMakes] = useState<"person" | "company" | "deal" | null>(null), stale = h?.crm.connected && h.crm.stale, go = (title: string, icon: IconName, href: string) => ({ title, icon, onClick: () => router.push(href) });
  useEffect(() => { if (stale) void call("home.refresh", { team }).then((r) => r.asked && refresh("home.get"), () => {}); }, [stale, team]);
  return (
    <>
      <PageHeader title="Home" subtitle={new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(new Date())}>
        <Menu trigger={<Button kind="primary" icon="plus">New</Button>} items={[...(h?.crm.connected ? ([["Person", "user", "person"], ["Company", "building", "company"], ["Deal", "handshake", "deal"]] as const).map(([title, icon, kind]) => ({ title, icon, onClick: () => setMakes(kind) })) : []), go("Task", "square-check", "/app/tasks"), go("Campaign", "paper-plane", "/app/campaigns"), go("Website test", "flask", "/app/tests/new")]} />
      </PageHeader>
      {error && !h ? <div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("home.get")} /></div> : !h ? <Waiting text="Loading today" /> : (
        <div className="flex min-h-0 flex-1"><div className="relative min-h-0 min-w-0 flex-1 overflow-y-auto"><Inside h={h} onOpen={open} /></div>{peek && <RecordPeek kind={peek.kind as Opens} id={peek.id} onClose={close} />}</div>
      )}
      <NewRecord kind={makes} onClose={() => setMakes(null)} onMade={() => refresh("home.get")} />
    </>
  );
}
function Inside({ h, onOpen }: { h: Data; onOpen: (kind: string, id: string) => void }) {
  const today = (h.tasks?.items.length ?? 0) + h.meetings.length, news = h.news.items, w = h.week, setup = !h.setup.hidden && h.setup.done < h.setup.rows.length, quiet = !h.asks.length && !h.ideas.length && !today && !news.length, some = w.people.n + w.people.before + w.clicks.n + w.clicks.before + (w.deals?.n ?? 0) > 0 || w.grade;
  if (quiet && !setup && !some) return <Empty icon="house" title="Nothing needs you right now" text="What needs a yes, what is due today and what is new shows up here."><ButtonLink kind="primary" href="/app/tests/new">New test</ButtonLink></Empty>;
  return (
    <div className="flex max-w-[1080px] flex-col gap-6 p-gutter">
      {h.crm.problem && <Notice tone="amber" text={h.crm.problem} />}
      {(h.asks.length > 0 || h.ideas.length > 0) && <Card title={`Waiting for a yes · ${h.asks.length + h.ideas.length}`}>{h.asks.map((a) => <Ask key={`${a.kind}${a.id}`} a={a} />)}{h.ideas.map((i) => <Line key={i.id} icon="star" title={i.title} note={`An idea for ${i.host}`}><ButtonLink size="small" href="/app/growth">See the idea</ButtonLink></Line>)}</Card>}
      {(today > 0 || news.length > 0) && <div className={cx("grid items-start gap-6", today > 0 && news.length > 0 && "lg:grid-cols-2")}>{today > 0 && <Today h={h} n={today} onOpen={onOpen} />}{news.length > 0 && <Card title="New since yesterday">{news.map((n, i) => <News key={i} n={n} onOpen={onOpen} />)}{h.news.more && <p className="px-4 py-2.5 text-meta text-fg-2">And more. Each person’s page shows everything.</p>}</Card>}</div>}
      {quiet && <p className="text-fg-2">Nothing needs you right now.</p>}
      {some && <section className="flex flex-col gap-2"><h2 className="text-section-title">This week</h2><div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="New people" value={w.people.n.toLocaleString()} now={w.people.n} was={w.people.before} good="up" href="/app/reports?dates=Last+7+days" />
        {w.deals && <Stat label="Open deals" value={w.deals.n.toLocaleString()} note={w.deals.amount && w.deals.currency ? `Worth ${cash(w.deals.amount, w.deals.currency)}` : undefined} href="/app/deals" />}
        <Stat label="Clicked an email" value={w.clicks.n.toLocaleString()} now={w.clicks.n} was={w.clicks.before} good="up" href="/app/reports?tab=marketing&dates=Last+7+days" />
        {w.grade && <Stat label="Website grade" value={letter(w.grade.score)} note={w.grade.host} href={`/app/tests/${w.grade.uuid}`} />}
      </div></section>}
      {setup && <Setup h={h} />}
    </div>
  );
}
const Line = ({ icon, title, note, children }: { icon: IconName; title: string; note: React.ReactNode; children?: React.ReactNode }) => <div className="flex min-h-14 items-center gap-3 px-4 py-2.5 max-sm:flex-wrap"><Icon name={icon} size={15} className="text-fg-2" /><div className="min-w-0 flex-1 basis-40"><p className="truncate font-medium">{title}</p><p className="truncate text-meta text-fg-2">{note}</p></div>{children}</div>;

function Ask({ a }: { a: Data["asks"][number] }) {
  const { team } = useApp(), { busy, error, act } = useAct(), campaign = a.kind === "campaign";
  return <><Line icon={campaign ? "paper-plane" : "diagram-project"} title={a.title} note={[campaign ? a.people === null ? "Campaign" : `To ${plural(a.people, "person", "people")}` : "Automation", a.mine ? `You asked ${ago(a.at)}` : `${a.by} asked ${ago(a.at)}`, a.note && `“${a.note}”`].filter(Boolean).join(" · ")}>
    {a.canApprove ? <ButtonLink size="small" kind="primary" href={campaign ? `/app/campaigns/${a.id}/review` : `/app/automations/${a.id}?review=1`}>Review</ButtonLink> : <span className="text-meta text-fg-2">Waiting for {a.of ?? "an admin"}</span>}
    {a.mine && <button type="button" disabled={busy} className={textLink} onClick={() => void act(async () => { await call(campaign ? "campaigns.withdraw" : "automations.withdraw", { team: team!, id: a.id }); refresh("home.get"); })}>Take it back</button>}</Line>{error && <Notice text={error} />}</>;
}
function Today({ h, n, onOpen }: { h: Data; n: number; onOpen: (kind: string, id: string) => void }) {
  const { team } = useApp(), [gone, setGone] = useState<Set<string>>(new Set()), { error, act } = useAct(), tasks = (h.tasks?.items ?? []).filter((t) => !gone.has(t.id));
  const put = (id: string, status: string) => call("crm.change", { team: team!, kind: "task", list: [{ id, values: { status } }] }).then(() => call("home.refresh", { team, force: true })).then(() => refresh("home.get"));
  const done = (t: { id: string; title: string }) => void act(async () => { setGone((g) => new Set(g).add(t.id)); const back = () => setGone((g) => { const x = new Set(g); x.delete(t.id); return x; }); try { await put(t.id, "DONE"); } catch (e) { back(); throw e; } undoable({ text: "Done.", undo: async () => { await put(t.id, "TODO"); back(); } }); });
  return (
    <Card title={`Today · ${n - gone.size > 0 ? n - gone.size : 0}`} action={<ButtonLink size="small" kind="ghost" href="/app/tasks">All tasks</ButtonLink>}>{error && <Notice text={error} />}
      {tasks.map((t) => <div key={t.id} className="flex min-h-13 items-center gap-2 py-2 pl-2 pr-4"><button type="button" aria-label={`Mark ${t.title} as done`} onClick={() => done(t)} className="grid size-9 shrink-0 place-items-center rounded-full text-fg-3 hover:text-sage"><Icon name="circle" size={17} /></button><button type="button" onClick={() => onOpen("task", t.id)} className="min-w-0 flex-1 rounded-tiny text-left"><span className="block truncate">{t.title}</span><span className="block truncate text-meta text-fg-2">{t.about.map((x) => x.title).join(", ")}{t.about.length > 0 && " · "}{t.late ? <span className="text-red">{t.daysLate > 0 ? `Overdue ${plural(t.daysLate, "day")}` : "Overdue"}</span> : "Today"}</span></button></div>)}
      {h.meetings.map((m) => <div key={m.id} className="flex min-h-13 items-center gap-2 py-2 pl-2 pr-4"><span className="grid size-9 shrink-0 place-items-center text-fg-2"><Icon name="calendar" size={15} /></span><button type="button" disabled={!m.person} onClick={() => m.person && onOpen("person", m.person)} className="min-w-0 flex-1 rounded-tiny text-left"><span className="block truncate">{time(m.startsAt)} {m.type}</span><span className="block truncate text-meta text-fg-2">{m.name}</span></button>{m.url && /^https:\/\//.test(m.url) && <ButtonLink size="small" href={m.url} target="_blank" rel="noreferrer">Join</ButtonLink>}</div>)}
      {!tasks.length && !h.meetings.length && <p className="px-4 py-3 text-fg-2">All done for today.</p>}{h.tasks?.more && <p className="px-4 py-2.5 text-meta text-fg-2">{plural(h.tasks.total - h.tasks.items.length, "more task")} in Tasks</p>}
    </Card>
  );
}
function News({ n, onOpen }: { n: Data["news"]["items"][number]; onOpen: (kind: string, id: string) => void }) {
  const router = useRouter(), k = n.kind, href = k === "test" ? n.about && `/app/tests/${n.about}` : k === "form.filled" ? `/app/forms${n.about ? `/${n.about}` : ""}` : k.startsWith("meeting.") ? "/app/meetings" : k.startsWith("invoice.") ? "/app/invoices" : k.startsWith("email.") && n.about ? `/app/campaigns/${n.about}` : k.startsWith("person.") ? "/app/people" : k.startsWith("company.") ? "/app/companies" : k.startsWith("deal.") ? "/app/deals" : null;
  const go = n.person ? () => onOpen("person", n.person!) : n.deal ? () => onOpen("deal", n.deal!) : n.company ? () => onOpen("company", n.company!) : href ? () => router.push(href) : undefined;
  return <button type="button" disabled={!go} onClick={go} className="flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left enabled:hover:bg-hover"><PartIcon kind={k === "test" ? "site.tested" : k} /><span className="min-w-0 flex-1 truncate">{n.title}{n.score !== null && ` · ${letter(n.score)}`}</span><span className="shrink-0 text-meta text-fg-2" title={when(n.at)}>{ago(n.at)}</span></button>;
}
const ROWS: Record<Data["setup"]["rows"][number]["id"], [string, string, string, string]> = {
  people: ["Bring in your people", "From a spreadsheet, or a Google Sheet", "Import", "/app/import"], sending: ["Set up sending", "So email comes from your own address", "Set up", "/app/settings/sending"], forms: ["Connect your forms", "Answers arrive on the right person", "Connect", "/app/forms"],
  meetings: ["Connect your meetings", "Bookings arrive on the right person", "Connect", "/app/meetings"], visits: ["Put the visits script on your website", "See what real people do there", "Set up", "/app/visits"], test: ["Test your website", "See what visitors struggle with", "New test", "/app/tests/new"],
};
function Setup({ h }: { h: Data }) {
  const { team } = useApp(), { busy, error, act } = useAct(), hide = (hidden: boolean) => call("home.hideSetup", { team: team!, hidden }).then(() => refresh("home.get"));
  return (
    <Card title={`Finish setting up · ${h.setup.done} of ${h.setup.rows.length} done`} action={h.setup.canHide && <Button size="small" kind="ghost" disabled={busy} onClick={() => void act(async () => { await hide(true); undoable({ text: "Setup is hidden for the team.", undo: () => hide(false) }); })}>Hide</Button>}>{error && <Notice text={error} />}
      {h.setup.rows.map((r) => { const [title, note, button, href] = ROWS[r.id]; return <div key={r.id} className="flex min-h-13 items-center gap-3 px-4 py-2"><Icon name={r.done ? "circle-check" : "circle"} size={16} className={r.done ? "text-sage" : "text-fg-3"} label={r.done ? "Done" : "Not done"} /><div className="min-w-0 flex-1"><p className={r.done ? "text-fg-2" : "font-medium"}>{title}</p>{!r.done && <p className="text-meta text-fg-2">{note}</p>}</div>{!r.done && <ButtonLink size="small" href={href}>{button}</ButtonLink>}</div>; })}
    </Card>
  );
}
