"use client";
// One builder for saved views, segments and the checks inside automations.
import { useState, type ReactNode } from "react";
import { OP_WORDS, OPS, type Field as Column, type Filter, type Op, type Rule } from "@climbos/crm";
import { showDay } from "@/lib/dates";
import { Combobox, MultiCombobox, type Option } from "./combobox";
import { DateField } from "./date";
import { Button, cx, Field, Icon, IconButton, NumberField, Select, useNarrow } from "./kit";
import { MemberPick, RecordsPick, useLookup } from "./lookup";

/** About what someone did, which climbOS answers from its history. */
export type Did = { did: boolean; what: string; /** Which form, campaign or page. */ detail?: string; times?: number; within?: { days: number } };
export type AnyFilter = { match: "all" | "any"; rules: AnyRule[] };
export type AnyRule = Rule | Did | AnyFilter;
/** Something a person can have done, and what it can be narrowed to. */
export type Doing = { id: string; title: string; details?: Option[]; detailWord?: string };
export const isGroup = (r: AnyRule): r is AnyFilter => "rules" in r;
export const isDid = (r: AnyRule): r is Did => "did" in r;
const bare = (op: Op) => op === "empty" || op === "filled";
export const complete = (r: AnyRule): boolean => isGroup(r) ? r.rules.some(complete) : isDid(r) ? Boolean(r.what) : bare(r.op) || (Array.isArray(r.value) ? r.value.length > 0 : r.value !== undefined && r.value !== "");
/** Only the rules that say something. */
export const ready = (f: AnyFilter): AnyFilter => ({ match: f.match, rules: f.rules.filter(complete).map((r) => (isGroup(r) ? ready(r) : r)) });
export const plain = (f: AnyFilter): Filter => ready(f) as Filter;
const same = { match: "all" as const, rules: [] };

function useWords(fields: Column[], doings: Doing[] = []) {
  const { members } = useLookup();
  return (r: AnyRule): string => {
    if (isGroup(r)) return `${r.rules.length} of ${r.match}`;
    if (isDid(r)) { const d = doings.find((x) => x.id === r.what), which = d?.details?.find((o) => o.id === r.detail)?.title; return `${r.did ? "Did" : "Didn’t"}: ${d?.title ?? "something"}${which ? ` ${which}` : ""}${r.times && r.times > 1 ? `, ${r.times} times or more` : ""}${r.within ? `, last ${r.within.days} days` : ""}`; }
    const f = fields.find((x) => x.key === r.field); if (!f) return "A field that was removed";
    if (bare(r.op)) return `${f.label} ${OP_WORDS[r.op]}`;
    if (r.op === "past" || r.op === "next") return `${f.label} ${OP_WORDS[r.op]} ${r.value} days`;
    if (Array.isArray(r.value)) { const names = r.value.map((v) => f.choices?.find((c) => c.value === v)?.label ?? (f.type === "member" ? members?.find((m) => m.id === v)?.title : undefined)); return `${f.label}${r.op === "none" ? " isn’t" : ":"} ${names.every(Boolean) ? names.join(", ") : `${r.value.length} chosen`}`; }
    if (f.type === "yes") return `${f.label}: ${r.value ? "yes" : "no"}`;
    return `${f.label} ${OP_WORDS[r.op]} ${r.op === "before" || r.op === "after" ? showDay(String(r.value)) : r.value}`;
  };
}

function FilterValue({ field: f, rule: r, onChange }: { field: Column; rule: Rule; onChange: (v: Rule["value"]) => void }) {
  const list = Array.isArray(r.value) ? r.value : [], text = typeof r.value === "string" ? r.value : "", n = Number(r.value ?? 0);
  if (bare(r.op)) return null;
  if (r.op === "any" || r.op === "none") return f.type === "record" && f.to ? <RecordsPick kind={f.to} label={f.label} value={list} onChange={onChange} className="min-w-40 flex-1" /> : f.type === "member" ? <Members label={f.label} value={list} onChange={onChange} /> : <MultiCombobox label={f.label} value={list} options={(f.choices ?? []).map((c) => ({ id: c.value, title: c.label, color: c.color }))} onChange={onChange} className="min-w-40 flex-1" />;
  if (r.op === "before" || r.op === "after") return <DateField label={f.label} value={text || null} onChange={(v) => onChange(v ?? "")} quick="past" />;
  if (r.op === "past" || r.op === "next") return <span className="flex items-center gap-2"><NumberField label={`${f.label}, days`} value={n || 7} onChange={onChange} min={1} max={3650} className="!w-16" />days</span>;
  if (f.type === "yes") return <Select label={f.label} value={r.value === false ? "no" : "yes"} options={["yes", "no"] as const} title={(v) => (v === "yes" ? "Yes" : "No")} onChange={(v) => onChange(v === "yes")} className="w-24" />;
  if (f.type === "number" || f.type === "money" || f.type === "rating") return <NumberField label={f.label} value={n} onChange={onChange} min={-1e12} max={1e12} />;
  return <Field label={f.label} placeholder="Type a word" value={text} onChange={onChange} className="!w-auto min-w-32 flex-1" />;
}
function Members({ label, value, onChange }: { label: string; value: string[]; onChange: (v: string[]) => void }) { return <MultiCombobox label={label} value={value} options={useLookup().members} onChange={onChange} className="min-w-40 flex-1" />; }
export const firstRule = (f: Column): Rule => { const op = OPS[f.type][0] as Op; return { field: f.key, op, value: f.type === "yes" ? true : op === "more" || (op === "is" && f.type !== "text") ? 0 : op === "any" ? [] : "" }; };
const DAYS = [0, 7, 30, 90, 365], TIMES = [1, 2, 3, 5, 10];

function Rows({ fields, doings, value, onChange, inner, names }: { fields: Column[]; doings: Doing[]; value: AnyFilter; onChange: (f: AnyFilter) => void; inner?: boolean; names: string }) {
  const narrow = useNarrow(), set = (n: number, r: AnyRule | null) => onChange({ ...value, rules: r ? value.rules.map((x, i) => (i === n ? r : x)) : value.rules.filter((_, i) => i !== n) });
  const options: Option[] = [...fields.map((f) => ({ id: f.key, title: f.label })), ...(doings.length ? [{ id: "\u0000did", title: "Did something", icon: "check" as const }, { id: "\u0000didnt", title: "Didn’t do something", icon: "ban" as const }] : [])];
  const pick = (id: string | null): AnyRule | null => { if (id?.startsWith("\u0000")) return { did: id === "\u0000did", what: doings[0]!.id, times: 1 }; const f = fields.find((x) => x.key === id); return f ? firstRule(f) : null; };
  const add = () => onChange({ ...value, rules: [...value.rules, firstRule(fields[0]!)] });
  return (
    <div className="flex flex-col gap-2" onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); add(); } }}>
      <div className="flex flex-wrap items-center gap-2">{inner ? "" : `${names} who match`.replace("companies who", "companies that").replace("deals who", "deals that")}<Select label="Match" value={value.match} options={["all", "any"] as const} title={(v) => v} onChange={(match) => onChange({ ...value, match })} className="w-20" />of these</div>
      {value.rules.map((r, n) => (
        <div key={n} className={cx("flex items-start gap-2 rounded-control", isGroup(r) ? "border border-line-2 p-2" : narrow && "border border-line-2 p-2", !complete(r) && !isGroup(r) && "border-l-2 !border-l-amber pl-2")}>
          {isGroup(r) ? <div className="min-w-0 flex-1"><Rows inner names={names} fields={fields} doings={doings} value={r} onChange={(g) => set(n, g)} /></div> : (
            <div className={cx("flex min-w-0 flex-1 flex-wrap items-center gap-2", narrow && "flex-col !items-stretch")}>
              <Combobox label="What to look at" value={isDid(r) ? (r.did ? "\u0000did" : "\u0000didnt") : r.field} options={options} onChange={(id) => { const next = pick(id); if (next) set(n, next); }} className={narrow ? "w-full" : "w-40"} />
              {isDid(r) ? (() => { const d = doings.find((x) => x.id === r.what); return <>
                <Combobox label="What they did" value={r.what} options={doings.map((x) => ({ id: x.id, title: x.title }))} onChange={(what) => what && set(n, { did: r.did, what, times: r.times, within: r.within })} className={narrow ? "w-full" : "w-48"} />
                {d?.details && <Combobox label={d.detailWord ?? "Which one"} placeholder={`Any ${d.detailWord ?? "of them"}`} clearable value={r.detail ?? null} options={d.details} onChange={(detail) => set(n, { ...r, detail: detail ?? undefined })} className={narrow ? "w-full" : "w-44"} />}
                {r.did && <Select label="How often" value={r.times ?? 1} options={TIMES} title={(t) => `at least ${t === 1 ? "once" : `${t} times`}`} onChange={(times) => set(n, { ...r, times })} className="w-36" />}
                <Select label="When" value={r.within?.days ?? 0} options={DAYS} title={(t) => (t ? (t === 365 ? "in the last year" : `in the last ${t} days`) : "at any time")} onChange={(t) => set(n, { ...r, within: t ? { days: t } : undefined })} className="w-40" />
              </>; })() : (() => { const f = fields.find((x) => x.key === r.field); return f ? <>
                <Select label="How" value={r.op} options={OPS[f.type] as readonly Op[]} title={(o) => OP_WORDS[o]} onChange={(op) => { const was = r.op, list = (o: Op) => o === "any" || o === "none", num = (o: Op) => o === "past" || o === "next"; set(n, { field: r.field, op, value: bare(op) ? undefined : list(op) ? (list(was) ? r.value : []) : num(op) ? (num(was) ? r.value : 7) : list(was) || num(was) || bare(was) ? firstRule({ ...f, type: f.type }).value ?? "" : r.value }); }} className="w-40" />
                <FilterValue field={f} rule={r} onChange={(v) => set(n, { ...r, value: v })} />
              </> : <span className="text-amber">This field was removed.</span>; })()}
            </div>
          )}
          <IconButton name="xmark" title="Remove" kind="ghost" onClick={() => set(n, null)} />
        </div>
      ))}
      <div className="flex gap-1"><Button size="small" kind="ghost" icon="plus" onClick={add}>Add filter</Button>{!inner && <Button size="small" kind="ghost" icon="plus" onClick={() => onChange({ ...value, rules: [...value.rules, { match: "any", rules: [firstRule(fields[0]!)] }] })}>Add group</Button>}</div>
    </div>
  );
}
export function FilterBuilder({ fields, value, onChange, doings = [], count, names }: { fields: Column[]; value: AnyFilter; onChange: (f: AnyFilter) => void; /** Given: they can also ask about what people did. */ doings?: Doing[]; count?: { n: number | undefined; busy?: boolean }; /** "People" */ names: string }) {
  const some = value.rules.some(complete);
  if (!fields.length) return <p className="text-fg-2">Loading the fields…</p>;
  return <div className="flex flex-col gap-2">{count && <p role="status" className={cx("text-meta", count.n === 0 && some ? "text-amber" : "text-fg-2")}>{count.n === undefined ? "Counting…" : count.n === 0 && some ? "Nobody matches yet" : `${count.n.toLocaleString()} match`}</p>}<Rows fields={fields} doings={doings} value={value} onChange={onChange} names={names} /></div>;
}
/** One chip for each rule. A click opens what `onOpen` opens, the cross takes it away. */
export function FilterChips({ fields, value, onChange, doings, onOpen }: { fields: Column[]; value: AnyFilter; onChange: (f: AnyFilter) => void; doings?: Doing[]; onOpen: () => void }): ReactNode {
  const say = useWords(fields, doings);
  return value.rules.some(complete) ? <div className="flex min-h-9 flex-wrap items-center gap-1.5 py-1">{value.rules.map((r, n) => complete(r) && <span key={n} className="inline-flex h-6 max-w-72 items-center rounded-chip bg-hover pl-2 text-meta"><button type="button" onClick={onOpen} className="truncate">{say(r)}</button><button type="button" aria-label={`Remove ${say(r)}`} onClick={() => onChange({ ...value, rules: value.rules.filter((_, i) => i !== n) })} className="grid size-6 shrink-0 place-items-center rounded-tiny text-fg-3 hover:text-fg"><Icon name="xmark" size={9} /></button></span>)}<button type="button" onClick={() => onChange(same)} className="rounded-tiny px-1 text-meta text-fg-2 hover:text-fg">Clear</button></div> : null;
}
/** The filter in plain words, for a summary. */
export function FilterWords({ fields, value, doings }: { fields: Column[]; value: AnyFilter; doings?: Doing[] }) { const say = useWords(fields, doings); return <>{value.rules.filter(complete).map(say).join(value.match === "all" ? ", and " : ", or ") || "Everyone"}</>; }
export { MemberPick };
