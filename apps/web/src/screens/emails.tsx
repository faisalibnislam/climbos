"use client";
// Email verification: one address, a list, the lists so far, and every address checked.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { explain, extract, fromCsv, KEPT_DAYS, keyOf, MOST, parse, suggestion, VERDICTS, verdictTitle, type Verdict } from "@climbos/email";
import { EMAIL } from "@climbos/cloud/money";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { download } from "@/lib/download";
import { day, money, when } from "@/lib/format";
import { Button, ButtonLink, Card, Confirm, Copy, cx, Empty, Field, Icon, IconButton, Menu, Meter, Notice, Pad, PageHeader, Row, Scroll, Search, Select, Sheet, Tabs, Tag, TextArea, textLink, Waiting, type IconName } from "@/ui/kit";
import { useApp } from "./app";

const TABS = [{ id: "check", title: "New check", href: "/app/email" }, { id: "lists", title: "Lists", href: "/app/email/lists" }, { id: "history", title: "History", href: "/app/email/history" }] as const;
const EmailTabs = ({ at }: { at: (typeof TABS)[number]["id"] }) => <Tabs tabs={TABS} value={at} />;

type List = Answer<"emails.lists">["lists"][number];
type Address = Omit<Answer<"emails.rows">["rows"][number], "from"> & { from?: string | null };

const looks: Record<Verdict, { icon: IconName; tone: "green" | "amber" | "red" | "gray"; ink: string; headline: string }> = {
  deliverable: { icon: "circle-check", tone: "green", ink: "text-sage", headline: "This address can receive email" },
  risky: { icon: "triangle-exclamation", tone: "amber", ink: "text-amber", headline: "This address might bounce" },
  undeliverable: { icon: "circle-xmark", tone: "red", ink: "text-red", headline: "Email to this address will bounce" },
  unknown: { icon: "circle-question", tone: "gray", ink: "text-fg-2", headline: "Nobody could confirm this address" },
};
const VerdictTag = ({ v }: { v: Verdict }) => <Tag text={verdictTitle[v]} icon={looks[v].icon} tone={looks[v].tone} />;
const domainOf = (email: string) => email.split("@").at(-1) ?? "";
const addresses = (n: number) => `${n.toLocaleString()} ${n === 1 ? "address" : "addresses"}`;
const price = `${money(EMAIL * 1000)} for 1,000 checks. Checks without an answer are free.`;
const refreshAll = () => refresh("emails.lists", "emails.get", "emails.rows", "credits.balance");

/** What a check found, what it means and what to do. */
function Result({ r, onCheck }: { r: Address; onCheck?: (email: string) => void }) {
  const v = r.verdict, d = domainOf(r.email);
  if (!v) return <p className="text-fg-2">This address hasn’t been checked yet.</p>;
  const facts: [string, string][] = [
    ...(r.mx[0] ? [["Mail server", r.mx[0]] as [string, string]] : []), ["Free email provider", r.free ? "Yes" : "No"],
    ...(r.acceptsAll === null ? [] : [["Domain accepts every address", r.acceptsAll ? "Yes" : "No"] as [string, string]]), ...(r.at ? [["Checked", when(r.at)] as [string, string]] : []),
  ];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3"><Icon name={looks[v].icon} size={22} className={cx("mt-0.5 shrink-0", looks[v].ink)} /><div className="min-w-0"><p className="text-title">{looks[v].headline}</p><p className="break-all text-fg-2">{r.email}</p></div></div>
      {r.suggestion && <div className="flex flex-wrap items-center gap-2 rounded-control bg-hover px-3 py-2"><span className="min-w-0 flex-1 break-words">Did you mean <b className="font-semibold">{r.suggestion}</b>?</span>{onCheck && <Button size="small" onClick={() => onCheck(r.suggestion!)}>Check it</Button>}</div>}
      <ul className="flex flex-col gap-3">{r.reasons.map((x) => { const e = explain(x, d); return <li key={x}><p className="font-medium">{e.line}</p><p className="text-fg-2">{e.meaning} {e.advice}</p></li>; })}</ul>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 border-t border-line pt-3 text-meta">{facts.map(([k, x]) => <div key={k} className="contents"><dt className="text-fg-2">{k}</dt><dd className="min-w-0 break-all">{x}</dd></div>)}</dl>
    </div>
  );
}

/** Starts a check of one address, then waits for its answer. */
function useSingle() {
  const { team } = useApp(), { busy, error, act } = useAct(), [id, setId] = useState<string | null>(null), [over, setOver] = useState(false);
  const { data } = useData("emails.get", id ? { team, uuid: id } : null, over ? undefined : 700), done = data?.status === "finished";
  useEffect(() => { if (done) { setOver(true); refreshAll(); } }, [done]);
  const check = (email: string) => void act(async () => { setId(null); setOver(false); const l = await call("emails.start", { team, name: "", single: true, addresses: [email] }); setId(l.uuid); });
  return { check, error, busy: busy || (id !== null && !done), result: done ? (data.row as Address | null) : null };
}

async function readFile(f: File): Promise<string[]> {
  if (/\.(xlsx?|numbers|ods|pages|docx?|pdf|zip)$/i.test(f.name)) throw new Error("Save the spreadsheet as CSV first, then choose that file.");
  if (f.size > 10_000_000) throw new Error("That file is over 10 MB. Split it into smaller ones.");
  const text = await f.text(), found = fromCsv(text);
  // A file without columns may still have addresses between other words.
  return found.length && found.some((a) => parse(a)) ? found : extract(text);
}

export function NewEmailCheck() {
  const { team } = useApp(), router = useRouter(), one = useSingle(), { data: l } = useData("emails.lists", { team }), { data: credit } = useData("credits.balance", { team });
  const [email, setEmail] = useState(""), [text, setText] = useState(""), [file, setFile] = useState<{ name: string; found: string[] } | null>(null), [name, setName] = useState(""), [over, setOver] = useState(false), [trouble, setTrouble] = useState<string | null>(null), picker = useRef<HTMLInputElement>(null), { busy, error, act } = useAct();
  const found = file ? file.found : extract(text), good = found.filter((a) => parse(a)).length, cost = good * EMAIL, left = credit ? credit.balance - credit.held : null, short = left !== null && cost > left, closed = l?.open === false;
  const take = async (f?: File) => { setTrouble(null); if (!f) return; try { const list = await readFile(f); if (!list.length) throw new Error("No email addresses in that file."); setFile({ name: f.name, found: list }); if (!name) setName(f.name.replace(/\.\w+$/, "").slice(0, 120)); } catch (e) { setTrouble(e instanceof Error ? e.message : "That file can’t be read."); } };
  const check = (e: string) => { setEmail(e); one.check(e); };
  return (
    <>
      <PageHeader title="Email checks" tabs={<EmailTabs at="check" />} subtitle="Find out which addresses will bounce before you send" />
      <Scroll width="max-w-[760px]"><div className="flex flex-col gap-section">
        {closed && <Notice tone="amber" text="Email verification isn’t open yet. climbOS is still setting up its mail checks." />}
        <Card title="One address"><Pad className="flex flex-col gap-4">
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (email.trim() && !one.busy) one.check(email); }}>
            <Field focus label="Email address" type="text" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="name@example.com" value={email} onChange={setEmail} maxLength={320} className="flex-1" />
            <Button kind="primary" type="submit" disabled={one.busy || closed || !email.trim()}>Check</Button>
          </form>
          {!one.busy && !one.result && suggestionFor(email) && <p className="text-meta text-fg-2">Did you mean <button type="button" className={textLink} onClick={() => setEmail(suggestionFor(email)!)}>{suggestionFor(email)}</button>?</p>}
          {one.error && <Notice text={one.error} />}
          {one.busy && !one.error && <Waiting text="Asking the mail server. Slow ones can take a minute." />}
          {one.result && !one.busy && <div className="border-t border-line pt-4"><Result r={one.result} onCheck={check} /><div className="mt-4 flex gap-2"><Copy text={one.result.email} label="Copy address" /><Button icon="arrows-rotate" onClick={() => check(one.result!.email)}>Check again</Button></div></div>}
        </Pad></Card>
        <Card title="A list" note={`${price} The same address twice counts once. Lists are deleted after ${KEPT_DAYS} days.`}>
          <Pad><div className={cx("flex flex-col gap-3 rounded-control", over && "outline-2 outline-offset-4 outline-leaf")} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void take(e.dataTransfer.files[0]); }}>
            {file ? <div className="flex items-center gap-3 rounded-control bg-hover px-3 py-2.5"><Icon name="folder" size={16} className="text-fg-2" /><span className="min-w-0 flex-1 truncate">{file.name}</span><IconButton name="xmark" title="Remove the file" kind="ghost" onClick={() => { setFile(null); setName(""); }} /></div>
              : <TextArea label="Email addresses" rows={7} placeholder={"Paste addresses, or drop a CSV file here\nann@example.com\nbob@example.com"} value={text} onChange={setText} spellCheck={false} />}
            <input ref={picker} type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" className="hidden" aria-label="Choose a CSV file" onChange={(e) => { void take(e.target.files?.[0]); e.target.value = ""; }} />
            {!file && <div><Button icon="arrow-up-from-bracket" onClick={() => picker.current?.click()}>Choose a CSV file</Button></div>}
            {trouble && <Notice text={trouble} />}
          </div></Pad>
          {found.length > 0 && <Pad className="flex flex-col gap-3">
            <Field label="Name of the list" placeholder="Name, such as December newsletter" value={name} onChange={setName} maxLength={120} />
            {found.length > MOST && <Notice tone="amber" text={`A list can have ${MOST.toLocaleString()} addresses. This one has ${found.length.toLocaleString()}, so split it first.`} />}
            {short && found.length <= MOST && <Notice tone="amber" text={`This list needs up to ${money(cost)}, and you have ${money(Math.max(0, left!))} of credit left.`}><Link href="/app/settings/credits" className="shrink-0 font-medium underline underline-offset-2">Buy credit</Link></Notice>}
            {error && <Notice text={error} />}
            <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-fg-2">{addresses(found.length)}{good < found.length && `, ${(found.length - good).toLocaleString()} written wrong`} · <span className="text-fg">up to {money(cost)}</span></p>
              <Button kind="primary" disabled={busy || closed || short || found.length > MOST} onClick={() => void act(async () => { const made = await call("emails.start", { team, name, single: false, addresses: found }); refreshAll(); router.push(`/app/email/lists/${made.uuid}`); })}>{busy ? "Starting…" : "Check the list"}</Button></div>
          </Pad>}
        </Card>
      </div></Scroll>
    </>
  );
}
const suggestionFor = (email: string) => { const a = parse(email); return a && suggestion(a); };

const state = (l: List) => (l.status === "checking" ? `${l.done.toLocaleString()} of ${l.total.toLocaleString()} checked` : l.status === "stopped" ? `Stopped after ${l.done.toLocaleString()} of ${l.total.toLocaleString()}` : addresses(l.total));
const share = (n: number, of: number) => (of ? (n / of > 0 && n / of < 0.01 ? "<1%" : `${Math.round((n / of) * 100)}%`) : "0%");

export function EmailLists() {
  const { team } = useApp(), { data, error } = useData("emails.lists", { team }, 4000), lists = data?.lists;
  return (
    <>
      <PageHeader title="Email checks" tabs={<EmailTabs at="lists" />} subtitle={`Kept for ${KEPT_DAYS} days, then deleted`}><ButtonLink kind="primary" icon="plus" href="/app/email">New check</ButtonLink></PageHeader>
      <Scroll>{error ? <Notice text={error.message} /> : !lists ? <Waiting text="Loading your lists" /> : !lists.length ? <Empty icon="envelope" title="No lists yet" text="Paste addresses or drop a CSV file, and climbOS asks each mail server whether the mailbox exists."><ButtonLink kind="primary" href="/app/email">Check a list</ButtonLink></Empty>
        : <Card>{lists.map((l) => (
          <Link key={l.uuid} href={`/app/email/lists/${l.uuid}`} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 first:rounded-t-card last:rounded-b-card hover:bg-hover">
            <span className="min-w-0 flex-1 basis-48"><span className="block truncate font-medium">{l.name}</span><span className="block truncate text-meta text-fg-2">{state(l)} · {day(l.date)}</span></span>
            {l.done > 0 && <Split l={l} className="w-40" />}
            <span className={cx("w-28 text-right text-meta", l.done ? looks.deliverable.ink : "text-fg-2")}>{l.done ? `${share(l.counts.deliverable, l.done)} deliverable` : "Waiting to start"}</span>
          </Link>
        ))}</Card>}</Scroll>
    </>
  );
}
const fills: Record<Verdict, string> = { deliverable: "bg-leaf", risky: "bg-amber", undeliverable: "bg-red", unknown: "bg-fg-3" };
/** The four results as parts of one bar. */
function Split({ l, className }: { l: List; className?: string }) {
  return <span role="img" aria-label={VERDICTS.map((v) => `${l.counts[v]} ${verdictTitle[v].toLowerCase()}`).join(", ")} className={cx("flex h-1.5 gap-0.5 overflow-hidden rounded-full", className)}>{VERDICTS.filter((v) => l.counts[v]).map((v) => <span key={v} className={cx("h-full min-w-0.5", fills[v])} style={{ flexGrow: l.counts[v] }} />)}</span>;
}

type Ask = { list: string | null; verdict?: Verdict; text: string; every?: number };
/** One page of addresses. Each page asks for its own, so a running check fills them in. */
function Page({ ask, cursor, first, onOpen }: { ask: Ask; cursor: string | null; first: boolean; onOpen: (r: Address) => void }) {
  const { team } = useApp(), [more, setMore] = useState(false), { data, error } = useData("emails.rows", { team, uuid: ask.list, verdict: ask.verdict, text: ask.text || undefined, cursor, count: 100 }, ask.every);
  if (error) return <li className="p-4"><Notice text={error.message} /></li>;
  if (!data) return <li className="p-4"><Waiting text="Loading addresses" /></li>;
  if (first && !data.rows.length) return <li className="px-4 py-10 text-center text-fg-2">{ask.text ? `No address matches “${ask.text}”.` : ask.verdict ? `No ${verdictTitle[ask.verdict].toLowerCase()} addresses.` : "Nothing here yet."}</li>;
  return (
    <>
      {data.rows.map((r) => (
        <li key={r.id}><button type="button" onClick={() => onOpen(r)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-left outline-offset-[-2px] hover:bg-hover sm:flex-nowrap">
          <span className="min-w-0 flex-1 basis-full sm:basis-0"><span className="block truncate">{r.email}</span>{r.suggestion && <span className="block truncate text-meta text-fg-2">Did you mean {r.suggestion}?</span>}{ask.list === null && <span className="block truncate text-meta text-fg-2">{r.from ?? "Single check"}{r.at && ` · ${day(r.at)}`}</span>}</span>
          <span className="min-w-0 flex-1 truncate text-meta text-fg-2 max-sm:order-1 sm:basis-0">{r.reasons[0] && explain(r.reasons[0], domainOf(r.email)).line}</span>
          <span className="shrink-0 sm:w-30">{r.verdict ? <VerdictTag v={r.verdict} /> : <Tag text="Waiting" icon="clock" />}</span>
        </button></li>
      ))}
      {data.cursor && (more ? <Page ask={ask} cursor={data.cursor} first={false} onOpen={onOpen} /> : <li className="p-3 text-center"><Button onClick={() => setMore(true)}>Show more</Button></li>)}
    </>
  );
}
function Rows({ ask, children }: { ask: Ask; children?: ReactNode }) {
  const [open, setOpen] = useState<Address | null>(null);
  return (
    <>
      <div className="rounded-card border border-line-2 bg-surface">{children && <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">{children}</div>}<ul key={`${ask.verdict} ${ask.text}`} className="divide-y divide-line">{<Page ask={ask} cursor={null} first onOpen={setOpen} />}</ul></div>
      {open && <One r={open} onClose={() => setOpen(null)} />}
    </>
  );
}
/** One address in a window, where it can be checked again. */
function One({ r, onClose }: { r: Address; onClose: () => void }) {
  const { team } = useApp(), again = useSingle(), { busy, error, act } = useAct(), shown = again.result ?? r, alone = r.from === null && r.list;
  return (
    <Sheet open title="Result" onClose={onClose} footer={<>
      {alone && !again.result && <Button kind="ghost" icon="xmark" className="mr-auto" disabled={busy} onClick={() => void act(async () => { await call("emails.remove", { team, uuid: r.list! }); refreshAll(); onClose(); })}>Delete</Button>}
      <Copy text={shown.email} label="Copy" /><Button icon="arrows-rotate" disabled={again.busy} onClick={() => again.check(shown.email)}>Check again</Button><Button kind="primary" onClick={onClose}>Done</Button></>}>
      <div className="flex flex-col gap-4">{(again.error ?? error) && <Notice text={(again.error ?? error)!} />}{again.busy && !again.error ? <Waiting text="Asking the mail server. Slow ones can take a minute." /> : <Result r={shown} onCheck={again.check} />}{again.result && <p className="text-meta text-fg-2">This is a new check, kept in History.</p>}</div>
    </Sheet>
  );
}
/** Waits for a pause in typing before it asks the server. */
function useSettled(value: string) {
  const [settled, setSettled] = useState(value);
  useEffect(() => { const t = setTimeout(() => setSettled(value.trim()), 250); return () => clearTimeout(t); }, [value]);
  return settled;
}
function Export({ list, name, verdict, text, disabled }: { list: string | null; name: string; verdict?: Verdict; text?: string; disabled?: boolean }) {
  const { team } = useApp(), { busy, error, act } = useAct(), q = new URLSearchParams({ team, ...(list ? { list } : {}), ...(verdict ? { verdict } : {}), ...(text ? { text } : {}) });
  return <>{error && <span role="alert" className="text-meta text-red">{error}</span>}<Button icon="arrow-up-from-bracket" disabled={busy || disabled} onClick={() => void act(() => download(`/api/export/emails?${q}`, `${name.replace(/[^\p{L}\p{N} ._-]+/gu, " ").trim() || "emails"}${verdict ? ` ${verdict}` : ""}.csv`))}>{busy ? "Exporting…" : verdict ? `Export ${verdictTitle[verdict].toLowerCase()}` : "Export CSV"}</Button></>;
}

export function EmailList({ id }: { id: string }) {
  const { team } = useApp(), router = useRouter(), [going, setGoing] = useState(true), { data: l, error } = useData("emails.get", { team, uuid: id }, going ? 1500 : undefined), [verdict, setVerdict] = useState<Verdict>(), [find, setFind] = useState(""), text = useSettled(find), [asks, setAsks] = useState(false), { busy, error: trouble, act } = useAct();
  const checking = l?.status === "checking", was = useRef(false);
  useEffect(() => { if (l) setGoing(checking); if (was.current && !checking) refreshAll(); was.current = checking; }, [l, checking]);
  if (error) return <><PageHeader title="List" /><Scroll><Notice text={error.message} /></Scroll></>;
  if (!l) return <><PageHeader title="List" /><Scroll><Waiting text="Loading the list" /></Scroll></>;
  const control = (command: "stop" | "resume") => void act(async () => { await call("emails.control", { team, uuid: id, command }); refreshAll(); });
  return (
    <>
      <PageHeader title={l.name} back={{ href: "/app/email/lists", title: "Lists" }} subtitle={`${addresses(l.total)} · ${day(l.date)}${l.charged ? ` · ${money(l.charged)}` : ""}`}>
        {checking && <Button icon="stop" disabled={busy} onClick={() => control("stop")}>Stop</Button>}
        {l.status === "stopped" && <Button icon="play" disabled={busy} onClick={() => control("resume")}>Check the rest</Button>}
        <Export list={id} name={l.name} verdict={verdict} disabled={!l.done} />
        <Menu trigger={<IconButton name="ellipsis" title="More" />} items={[{ title: "Delete list…", danger: true, onClick: () => setAsks(true) }]} />
      </PageHeader>
      <Scroll><div className="flex flex-col gap-5">
        {trouble && <Notice text={trouble} />}
        {l.status !== "finished" && <div role="status" className="flex flex-col gap-1.5"><Meter value={l.done} total={l.total} label="Progress" /><p className="text-meta text-fg-2">{checking ? `${l.done.toLocaleString()} of ${l.total.toLocaleString()} checked. You can close this page. Many addresses at one company take longer, because its mail server is asked slowly.` : `Stopped. ${(l.total - l.done).toLocaleString()} addresses weren’t checked or charged.`}</p></div>}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{VERDICTS.map((v) => (
          <button key={v} type="button" aria-pressed={verdict === v} onClick={() => setVerdict(verdict === v ? undefined : v)} className={cx("flex flex-col gap-1 rounded-card border px-4 py-3 text-left", verdict === v ? "border-fg bg-hover" : "border-line-2 hover:bg-hover")}>
            <span className="flex items-center gap-1.5 text-meta text-fg-2"><Icon name={looks[v].icon} size={12} className={looks[v].ink} />{verdictTitle[v]}</span><span className="flex items-baseline gap-2"><span className="text-page-title tabular-nums">{l.counts[v].toLocaleString()}</span><span className="text-meta tabular-nums text-fg-2">{share(l.counts[v], l.done)}</span></span>
          </button>
        ))}</div>
        {l.done > 0 && <Split l={l} />}
        <Rows ask={{ list: id, verdict, text, every: checking ? 3000 : undefined }}><Search value={find} onChange={setFind} placeholder="Find an address or domain" className="min-w-48 flex-1" />{verdict && <Button icon="xmark" onClick={() => setVerdict(undefined)}>{verdictTitle[verdict]}</Button>}</Rows>
      </div></Scroll>
      <Confirm open={asks} title={`Delete ${l.name}?`} text="The addresses and their results are deleted for good. What the checks cost isn’t refunded." actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { await call("emails.remove", { team, uuid: id }); refresh("emails.lists", "credits.balance"); router.push("/app/email/lists"); }) }]} onClose={() => setAsks(false)} />
    </>
  );
}

export function EmailHistory() {
  const [verdict, setVerdict] = useState<Verdict | "">(""), [find, setFind] = useState(""), text = useSettled(find), ask = { list: null, verdict: verdict || undefined, text };
  return (
    <>
      <PageHeader title="Email checks" tabs={<EmailTabs at="history" />} subtitle={`Every address checked in the last ${KEPT_DAYS} days`}><Export list={null} name="climbOS email checks" verdict={ask.verdict} text={text} /></PageHeader>
      <Scroll><Rows ask={ask}><Search value={find} onChange={setFind} placeholder="Find an address or domain" className="min-w-48 flex-1" /><Select label="Show" value={verdict} options={["", ...VERDICTS] as const} title={(v) => (v ? verdictTitle[v] : "All results")} onChange={setVerdict} className="w-40" /></Rows></Scroll>
    </>
  );
}
/** For the credit page: what checks cost. */
export const EmailSpend = ({ lists }: { lists: { uuid: string; name: string; single: boolean; charged: number; at: number }[] }) => lists.map((l) => <Row key={l.uuid} title={l.single ? l.name : <Link href={`/app/email/lists/${l.uuid}`} className="hover:underline">{l.name}</Link>} note={`${l.single ? "Email check" : "Email list"} · ${day(l.at)}`}><span className="tabular-nums">{l.charged < 10_000 ? "<$0.01" : money(l.charged)}</span></Row>);
