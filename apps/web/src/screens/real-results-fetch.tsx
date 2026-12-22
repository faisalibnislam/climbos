"use client";
// "Get from Google Ads", "Get from Meta" and "Count replies in Gmail" on a report: reads the real numbers and offers each as a result. Nothing is saved before Add.
import { MOST_THREADS, NOT_COUNTED, replyRate } from "@climbos/cloud/accounts";
import type { SubjectType } from "@climbos/engine";
import { useCallback, useEffect, useRef, useState } from "react";
import { call, refresh, useAct, useData, type Answer, type Problem } from "@/lib/call";
import { NAME, SOURCES, type Origin } from "@/lib/connect";
import { measureName } from "@/lib/measures";
import { Button, cx, Meter, Notice, Segmented, Select, Tag, Waiting } from "@/ui/kit";
import { AccountPicker, Ended, plainly, Trouble, useAccounts, type Accounts, type Choice } from "./account-picker";
import { spends, useApp, type App } from "./app";

type Fetched = Answer<"googleAds.results">;
type Proposal = Fetched["proposals"][number];
type Days = 7 | 14 | 30 | 90;
type Length = "long" | "short";
const DAYS = (["7", "14", "30", "90"] as const).map((id) => ({ id, title: `${id} days` }));
/** One test whose numbers are asked for. In a comparison each side has its own. */
export type FetchSide = { uuid: string; name: string; /** An email's subject line, which is how it is found in the mailbox. */ subject: string };

/** 2026-11-22 as November 22, or Nov 22 in a note. */
const dateOf = (at: string | number, month: Length) => new Intl.DateTimeFormat("en-US", { day: "numeric", month, ...(typeof at === "string" ? { timeZone: "UTC" } : {}) }).format(new Date(at));

/** Each number with what it was counted from, and Add. A line the report has already says so, and newer numbers from the same account take the earlier ones' place. */
function Lines({ team, uuid, type, provider, proposals, about, added }: { team: App["team"]; uuid: string; type: SubjectType; provider: Origin["provider"]; proposals: Proposal[]; /** What each was counted from, and when: long on the screen, short in the saved note. */ about: (p: Proposal, month: Length) => string; added: () => void }) {
  const { data } = useData("outcomes.forRun", { team, uuid }), { busy, error, act } = useAct(), going = useRef(false), [doing, setDoing] = useState(""), [sent, setSent] = useState<string[]>([]);
  // Only what was fetched from this account counts as listed: a typed result can read the same.
  const fetched = (data?.outcomes ?? []).filter((o) => o.source === provider), all = fetched.map((o) => `${o.measure} ${o.note}`).join("\n"), listed = all.split("\n");
  // Just added counts as added until the report lists it. After that the report decides, so a result removed there can be added again.
  useEffect(() => { const now = new Set(all.split("\n")); setSent((s) => (s.some((k) => now.has(k)) ? s.filter((k) => !now.has(k)) : s)); }, [all]);
  const add = (p: Proposal, note: string, say: string) => {
    if (going.current || p.value === null) return;
    const value = p.value;
    going.current = true; setDoing(say);
    void act(async () => { await call("outcomes.add", { team, uuid, measure: p.measure, value, note, source: provider }); setSent((s) => [...s, `${p.measure} ${note}`]); added(); }).finally(() => { going.current = false; });
  };
  return (
    <>
      <ul className="divide-y divide-line rounded-card border border-line-2 bg-surface">{proposals.map((p) => {
        const note = `From ${NAME[provider]}: ${about(p, "short")}`, key = `${p.measure} ${note}`, name = measureName(p.measure, type), rate = name.toLowerCase(), had = fetched.some((o) => o.measure === p.measure);
        return (
          <li key={p.measure} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5">
            <div className="min-w-0 flex-1 basis-40"><p>{name} <span className="font-medium tabular-nums">{p.value === null ? "–" : `${p.value}%`}</span></p><p className="text-meta tabular-nums text-fg-2">{about(p, "long")}{p.value === null && ". Too few to give a rate."}</p></div>
            {p.value !== null && (listed.includes(key) || sent.includes(key) ? <Tag tone="green" icon="check" text="Added" /> : <Button size="small" disabled={busy} aria-label={had ? `Update the ${rate} to ${p.value}%` : `Add the ${rate} of ${p.value}%`} onClick={() => add(p, note, `${had ? "Updating" : "Adding"} the ${rate}…`)}>{had ? "Update" : "Add"}</Button>)}
          </li>
        );
      })}</ul>
      {busy && <Waiting text={doing} />}
      {error && <Notice text={error} />}
    </>
  );
}
const Notes = ({ notes }: { notes: string[] }) => <ul className="flex flex-col gap-1 text-meta text-fg-2">{notes.map((n) => <li key={n} className="break-words">{n}</li>)}</ul>;

/** Meta counts a Page's post from the day it went out, whatever days are asked for. A post's id is `<page>_<number>`. */
const isPost = (o: Origin | null | undefined) => o?.provider === "meta" && o.item.includes("_");
type SideProps = { team: App["team"]; type: SubjectType; side: FetchSide; days: Days; accounts: Accounts | null; origin: Origin | null; /** Told whether the choice of days means nothing here. */ fixed: (uuid: string, is: boolean) => void; added: () => void };
/** The numbers of one ad or post. Without a known one it asks which one first, and remembers the answer. */
function AdNumbers({ team, type, side, days: chosen, accounts, origin: known, fixed, added }: SideProps) {
  const [picked, setPicked] = useState<Origin | null>(null), origin = picked ?? known, post = isPost(origin), days: Days = post ? 30 : chosen, thing = post ? "post" : "ad", provider = SOURCES[type]!, name = NAME[provider], [choosing, setChoosing] = useState(false), canPick = Boolean(accounts?.live.length);
  const [state, setState] = useState<{ days: Days; busy: boolean; got?: Fetched; problem?: Problem } | null>(null), work = useRef<AbortController | null>(null), now = state?.days === days ? state : null;
  useEffect(() => { fixed(side.uuid, post); }, [fixed, side.uuid, post]);
  // Not when the days change because a post was just picked: that one is being asked for already.
  const asking = useRef<Days | null>(null);
  useEffect(() => { if (asking.current !== days) { work.current?.abort(); setState(null); } }, [days]);
  useEffect(() => () => work.current?.abort(), []);
  const ask = async (o: Origin) => {
    work.current?.abort();
    const days: Days = isPost(o) ? 30 : chosen, mine = (work.current = new AbortController()), at = { team, id: o.connection as never, ad: o.item, days };
    asking.current = days; setState({ days, busy: true });
    try {
      const got = provider === "googleAds" ? await call("googleAds.results", { ...at, account: o.account, ...(o.via ? { via: o.via } : {}) }, mine.signal) : await call("meta.results", { ...at, ...(isPost(o) ? { page: o.account } : {}) }, mine.signal);
      if (!mine.signal.aborted) setState({ days, busy: false, got });
    } catch (e) { if (!mine.signal.aborted) setState({ days, busy: false, problem: plainly(e) }); }
  };
  const pick = async (c: Choice, say: (doing: string) => void, signal: AbortSignal) => {
    if (c.kind === "mail") return;
    const o: Origin = c.kind === "post" ? { provider, connection: c.connection, account: c.page, item: c.post } : { provider, connection: c.connection, account: c.account, ...(c.via ? { via: c.via } : {}), item: c.ad };
    say("Remembering your choice…");
    await call("origins.remember", { team, uuid: side.uuid, origin: o as never }, signal);
    if (signal.aborted) return;
    refresh("origins.of"); setPicked(o); setChoosing(false); void ask(o);
  };
  if (!origin && !canPick) return accounts ? <Ended way={accounts} /> : null;
  const got = now?.got;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button icon="rectangle-ad" disabled={now?.busy} onClick={() => (origin ? void ask(origin) : setChoosing(true))}>Get from {name}</Button>
        {origin && canPick && <Button kind="ghost" disabled={now?.busy} onClick={() => setChoosing(true)}>{type === "socialPost" ? "Choose another" : "Choose another ad"}</Button>}
      </div>
      {now?.busy && <Waiting text={`Asking ${name} how the ${thing} did…`} />}
      {now?.problem && <Trouble problem={now.problem} way={accounts ?? { provider, canConnect: false }} again={origin ? () => void ask(origin) : undefined} />}
      {got && got.proposals.length > 0 && <Lines team={team} uuid={side.uuid} type={type} provider={provider} proposals={got.proposals} about={(p, m) => `${p.counts}, ${dateOf(got.from, m)} to ${dateOf(got.to, m)}`} added={added} />}
      {got && <Notes notes={got.notes} />}
      {choosing && accounts && <AccountPicker type={type} accounts={accounts} take={pick} onClose={() => setChoosing(false)} />}
    </>
  );
}

/** Three calls a minute at most, however many counts a report runs: each reads up to 50 emails with their answers, which is near what Gmail allows. */
const APART = 20_000;
let lastAsked = 0;
async function myTurn(signal: AbortSignal): Promise<void> {
  for (let left = lastAsked + APART - Date.now(); left > 0; left = lastAsked + APART - Date.now()) {
    await new Promise<void>((done) => { const t = setTimeout(done, left); signal.addEventListener("abort", () => { clearTimeout(t); done(); }, { once: true }); });
    if (signal.aborted) return;
  }
  lastAsked = Date.now();
}
type Count = { sent: number; replied: number; bounced: number; looked: number; page?: string };
type Counting = { days: Days; busy: boolean; so: Count; /** When it was done. */ at?: number; problem?: Problem };
const NONE: Count = { sent: 0, replied: 0, bounced: 0, looked: 0 };
/** Counts the answers to one cold email in the person's own mailbox. Only the whole count is ever offered as a rate. */
function Replies({ team, type, side, days, accounts, origin, added }: SideProps) {
  const live = accounts?.live ?? [], [chosen, setChosen] = useState<string | null>(null), box = chosen ?? origin?.connection ?? live[0]?.id;
  const [state, setState] = useState<Counting | null>(null), work = useRef<AbortController | null>(null), now = state?.days === days ? state : null;
  useEffect(() => () => { work.current?.abort(); setState(null); }, [days]);
  const count = async (id: string, from: Count) => {
    work.current?.abort();
    const mine = (work.current = new AbortController());
    let so = from;
    setState({ days, busy: true, so });
    try {
      for (;;) {
        await myTurn(mine.signal);
        if (mine.signal.aborted) return;
        const got = await call("gmail.replies", { team, id: id as never, subject: side.subject, days, ...(so.page ? { page: so.page } : {}) }, mine.signal);
        if (mine.signal.aborted) return;
        // A next page begins with how many emails were looked at so far.
        so = { sent: so.sent + got.sent, replied: so.replied + got.replied, bounced: so.bounced + got.bounced, looked: got.next ? parseInt(got.next, 10) || so.looked : so.looked, page: got.next };
        if (!got.next) return setState({ days, busy: false, so, at: Date.now() });
        setState({ days, busy: true, so });
      }
    } catch (e) { if (!mine.signal.aborted) setState({ days, busy: false, so, problem: plainly(e) }); }
  };
  if (!side.subject.trim()) return null;
  if (!box) return accounts ? <Ended way={accounts} /> : null;
  const stop = () => { work.current?.abort(); setState(null); }, so = now?.so, done = now?.at;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {live.length > 1 && <Select label="Mailbox" value={box} options={live.map((c) => c.id as string)} title={(id) => live.find((c) => c.id === id)?.label ?? "Mailbox"} disabled={now?.busy} onChange={(id) => { stop(); setChosen(id); }} />}
        {now?.busy ? <Button icon="stop" onClick={stop}>Stop</Button> : <Button icon="reply" onClick={() => void count(box, NONE)}>Count replies in Gmail</Button>}
      </div>
      {now?.busy && so && (so.looked ? <div role="status" className="flex flex-col gap-1.5"><Meter value={so.looked} total={MOST_THREADS} label="Emails looked at" /><p className="text-meta tabular-nums text-fg-2">Looked at {so.looked} emails, {MOST_THREADS} at most. Gmail allows a few hundred a minute.</p></div> : <Waiting text="Looking for the emails you sent with this subject line. Gmail allows a few hundred a minute." />)}
      {now?.problem && so && <Trouble problem={now.problem} way={accounts ?? { provider: "gmail", canConnect: false }} again={() => void count(box, so)} />}
      {done && so && <>
        {so.sent > so.bounced ? <Lines team={team} uuid={side.uuid} type={type} provider="gmail" proposals={replyRate(so)} about={(p, m) => `${p.counts}, ${so.bounced} bounced, ${days} days to ${dateOf(done, m)}`} added={added} />
          : <p>{!so.sent ? "No email with this subject line was sent from this mailbox in these days." : so.sent === 1 ? "The one email bounced, so there is no reply rate." : `All ${so.sent} emails bounced, so there is no reply rate.`}</p>}
        <Notes notes={[NOT_COUNTED]} />
      </>}
    </>
  );
}

/** One test's numbers, once it is known where it came from. */
function Side(p: Omit<SideProps, "origin">) {
  const { data, error } = useData("origins.of", { team: p.team, uuid: p.side.uuid }), provider = SOURCES[p.type];
  if (error) return <Notice text={error.message} />;
  if (data === undefined) return <Waiting text="Looking up where this came from" />;
  const origin: Origin | null = data?.usable && data.provider === provider ? { provider: data.provider, connection: data.connection, account: data.account, ...("via" in data && data.via ? { via: data.via } : {}), item: data.item } : null;
  return provider === "gmail" ? <Replies {...p} origin={origin} /> : <AdNumbers {...p} origin={origin} />;
}

/** Real numbers from a connected account. Nothing for a type whose results no account knows, for a Viewer, or when there never was an account to ask. */
export function FetchResults({ uuid, type, subject, sides, added }: { uuid: string; type: SubjectType; subject: string; /** Every side of a comparison, so their numbers stand side by side. Who won is the person's to say. */ sides?: FetchSide[]; added: () => void }) {
  const app = useApp() as App | null, provider = SOURCES[type], may = app !== null && provider !== undefined && (provider !== "gmail" || type === "coldEmail") && spends(app.role), team = app?.team as App["team"];
  const accounts = useAccounts(type), { data: origin } = useData("origins.of", may ? { team, uuid } : null), [days, setDays] = useState<Days>(30);
  const [still, setStill] = useState<Record<string, boolean>>({}), fixed = useCallback((id: string, is: boolean) => setStill((s) => (s[id] === is ? s : { ...s, [id]: is })), []);
  if (!may || origin === undefined || (!origin?.usable && !accounts) || (provider === "gmail" && !subject.trim())) return null;
  if (!origin?.usable && !accounts?.live.length) return <div className="p-4"><Ended way={accounts!} /></div>;
  const shown = sides && sides.length > 1 ? sides : [{ uuid, name: "", subject }];
  const choose = !shown.every((s) => still[s.uuid] ?? (s.uuid === uuid && origin?.usable && isPost(origin as Origin)));
  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 empty:hidden">{choose && <><span aria-hidden="true">Last</span><Segmented label="How far back" value={`${days}`} options={DAYS} onChange={(d) => setDays(Number(d) as Days)} /></>}{accounts?.fake && <Tag tone="amber" text="Pretend accounts" />}</div>
      <div className={cx("grid items-start gap-x-6 gap-y-5", shown.length > 1 && "md:grid-cols-2")}>
        {shown.map((s) => <section key={s.uuid} aria-label={s.name || undefined} className="flex min-w-0 flex-col gap-3">{s.name && <h3 className="text-ui font-medium">{s.name}</h3>}<Side team={team} type={type} side={s} days={days} accounts={accounts} fixed={fixed} added={added} /></section>)}
      </div>
    </div>
  );
}
