"use client";
// Every action that cost money, and the credit that came in. Staff and teams on their own key see Anthropic's price.
import Link from "next/link";
import { useMemo, useState } from "react";
import { useData, type Answer } from "@/lib/call";
import { money, plural, when } from "@/lib/format";
import { Button, Card, cx, Icon, type IconName, Row, Select, Waiting } from "@/ui/kit";
import { useApp } from "./app";

type Line = Answer<"spending.list">["lines"][number];
type Kind = Line["kind"];
const RANGES = ["month", "last", "30", "90", "year", "12"] as const;
type Range = (typeof RANGES)[number];
const RANGE_NAME: Record<Range, string> = { month: "This month", last: "Last month", "30": "Last 30 days", "90": "Last 90 days", year: "This year", "12": "Last 12 months" };
const TYPES = ["all", "test", "visitors", "questions", "translate", "assistant", "search", "rewrite", "results", "credit"] as const;
type Type = (typeof TYPES)[number];
const TYPE_NAME: Record<Type, string> = { all: "Everything", test: "Tests", visitors: "People", questions: "Questions to people", translate: "Translations", assistant: "Assistant", search: "Searches", rewrite: "Subject lines, headlines and post text", results: "Results pages", credit: "Credit added" };
/** The cloud can know a kind before this page does, so each lookup has a fallback. */
const ICON: Record<Kind, IconName> = { test: "globe", visitors: "users", questions: "message-question", translate: "language", assistant: "sparkles", search: "magnifying-glass", rewrite: "pen", results: "file-lines", credit: "circle-dollar" };

const DAY = 86_400_000;
/** Midnight tonight, so the range stays the same while the page is open. */
function span(r: Range): { from: number; to: number } {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth(), tomorrow = new Date(y, m, now.getDate() + 1).getTime();
  switch (r) {
    case "month": return { from: new Date(y, m, 1).getTime(), to: new Date(y, m + 1, 1).getTime() };
    case "last": return { from: new Date(y, m - 1, 1).getTime(), to: new Date(y, m, 1).getTime() };
    case "30": return { from: tomorrow - 30 * DAY, to: tomorrow };
    case "90": return { from: tomorrow - 90 * DAY, to: tomorrow };
    case "year": return { from: new Date(y, 0, 1).getTime(), to: new Date(y + 1, 0, 1).getTime() };
    case "12": return { from: new Date(y - 1, m + 1, 1).getTime(), to: new Date(y, m + 1, 1).getTime() };
  }
}
/** Below a cent still shows, so a small action never reads as free. */
const amount = (n: number) => (n > 0 && n < 10_000 ? "<$0.01" : money(n));
const spent = (lines: Line[], from: number, to: number) => lines.reduce((s, l) => (l.kind !== "credit" && l.at >= from && l.at < to ? s + l.amount : s), 0);

function csv(lines: Line[]) {
  const cell = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
  const rows = [["Date", "Action", "Type", "By", "Amount (USD)", "Shown as"], ...lines.map((l) => [new Date(l.at).toISOString(), l.label, TYPE_NAME[l.kind] ?? "Other", l.by ?? "", ((l.kind === "credit" ? 1 : -1) * l.amount / 1_000_000).toFixed(4), l.kind === "credit" ? "Credit added" : l.real ? "Anthropic cost" : "Credit"])];
  const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(",")).join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = `climbos-spending-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Spending() {
  const { team } = useApp(), [range, setRange] = useState<Range>("month"), [type, setType] = useState<Type>("all"), [open, setOpen] = useState<string | null>(null);
  const chosen = useMemo(() => span(range), [range]), both = useMemo(() => ({ from: span("last").from, to: span("month").to }), []);
  const { data, error } = useData("spending.list", { team, ...chosen }), { data: months } = useData("spending.list", { team, ...both });
  const shown = data?.lines.filter((l) => type === "all" || l.kind === type) ?? [];
  const real = data ? data.staff || data.lines.some((l) => l.real && l.kind !== "credit") : false;
  const thisMonth = span("month"), lastMonth = span("last");
  return (
    <section aria-label="Spending" className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3">
        {[["Spent this month", thisMonth], ["Last month", lastMonth]].map(([k, s]) => (
          <div key={k as string} className="rounded-card border border-line-2 bg-surface p-4">
            <div className="text-meta text-fg-2">{k as string}</div>
            <div className="text-figure tabular-nums">{months ? money(spent(months.lines, (s as { from: number }).from, (s as { to: number }).to)) : "…"}</div>
            {months?.more && <div className="text-meta text-fg-2">Some older tests aren’t counted.</div>}
          </div>
        ))}
      </div>
      <Card title="Spending" note={real ? "Amounts are what Anthropic charged." : "Amounts are in credit. Credit added shows as a plus."} action={<Button size="small" disabled={!shown.length} onClick={() => csv(shown)}>Download CSV</Button>}>
        <div className="flex flex-wrap gap-2 p-3">
          <Select label="Dates" className="w-44" value={range} options={RANGES} title={(r) => RANGE_NAME[r]} onChange={(r) => { setRange(r); setOpen(null); }} />
          <Select label="Type" className="w-60" value={type} options={TYPES} title={(t) => TYPE_NAME[t]} onChange={setType} />
          {data && <span className="ml-auto self-center text-meta text-fg-2 tabular-nums">{plural(shown.length, "item", "items")}</span>}
        </div>
        {error && <Row title={<span className="text-red">{error.message}</span>} />}
        {!data && !error && <div className="p-4"><Waiting now text="Adding up what was spent" /></div>}
        {data && !shown.length && <Row title={<span className="text-fg-2">Nothing in these dates.</span>} />}
        {shown.map((l) => <Item key={l.id} line={l} open={open === l.id} onToggle={() => setOpen(open === l.id ? null : l.id)} />)}
        {data?.more && <Row title={<span className="text-fg-2">Some older tests aren’t listed, so these dates cost more than this. Choose fewer days to see them.</span>} />}
      </Card>
    </section>
  );
}

function Item({ line: l, open, onToggle }: { line: Line; open: boolean; onToggle: () => void }) {
  const credit = l.kind === "credit", more = l.kind === "test" && (Boolean(l.run) || Boolean(l.parts?.length));
  const note = [when(l.at), l.by, l.chat ? `On ${l.chat}` : null, l.calls > 1 ? plural(l.calls, "request", "requests") : null].filter(Boolean).join(" · ");
  return (
    <div>
      <div className="flex min-h-13 items-center gap-3 px-4 py-2.5">
        <span className={cx("grid size-8 shrink-0 place-items-center rounded-control border border-line-2", credit ? "bg-lime-soft/50 text-sage" : "text-fg-2")}><Icon name={ICON[l.kind] ?? "bolt"} size={14} /></span>
        <div className="min-w-0 flex-1">
          <div className="truncate">{l.run ? <Link href={`/app/tests/${l.run}`} className="hover:underline">{l.label}</Link> : l.study ? <Link href={`/app/studies/${l.study}`} className="hover:underline">{l.label}</Link> : l.label}</div>
          <div className="truncate text-meta text-fg-2">{note}</div>
        </div>
        <span className={cx("tabular-nums", credit && "text-sage")}>{credit && l.amount > 0 ? "+" : ""}{credit ? money(l.amount) : l.chat ? "$0" : amount(l.amount)}</span>
        {more ? <button type="button" aria-expanded={open} aria-label={`What ${l.label} cost`} onClick={onToggle} className="grid size-7 place-items-center rounded-control text-fg-2 hover:bg-hover"><Icon name={open ? "chevron-down" : "chevron-right"} size={12} /></button> : <span className="size-7 shrink-0" />}
      </div>
      {open && more && (l.parts ? <Audiences parts={l.parts} /> : <Steps uuid={l.run!} />)}
    </div>
  );
}

/** An audience test: each audience's share, which opens into its own steps, and the matching pass. */
function Audiences({ parts }: { parts: NonNullable<Line["parts"]> }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="mx-4 mb-3 ml-15 flex flex-col gap-1">
      {parts.map((p) => (
        <div key={p.run ?? p.label}>
          <div className="flex items-center justify-between gap-3 rounded-control px-3 py-1.5 text-meta hover:bg-hover/60">
            <span className="min-w-0 truncate">{p.run ? <Link href={`/app/tests/${p.run}`} className="hover:underline">{p.label}</Link> : p.label}</span>
            <span className="flex items-center gap-2"><span className="tabular-nums">{amount(p.amount)}</span>{p.run ? <button type="button" aria-expanded={open === p.run} aria-label={`What ${p.label} cost`} onClick={() => setOpen(open === p.run ? null : p.run)} className="grid size-6 place-items-center rounded-control text-fg-2 hover:bg-hover"><Icon name={open === p.run ? "chevron-down" : "chevron-right"} size={10} /></button> : <span className="size-6" />}</span>
          </div>
          {open === p.run && p.run && <div className="-ml-11"><Steps uuid={p.run} /></div>}
        </div>
      ))}
    </div>
  );
}

function Steps({ uuid }: { uuid: string }) {
  const { team } = useApp(), { data, error } = useData("spending.steps", { team, uuid });
  return (
    <div className="mx-4 mb-3 ml-15 rounded-control bg-hover/60 px-3 py-2 text-meta">
      {error ? <span className="text-red">{error.message}</span> : !data ? <span className="text-fg-2">Adding up…</span> : !data.length ? <span className="text-fg-2">No steps recorded for this test.</span> :
        data.map((s) => <div key={s.label} className="flex justify-between gap-3 py-0.5"><span>{s.label} <span className="text-fg-2">· {plural(s.calls, "request", "requests")}</span></span><span className="tabular-nums">{amount(s.amount)}</span></div>)}
    </div>
  );
}
