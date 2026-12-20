"use client";
// How a value looks, and how it is changed. Tables, records and filters all use these two.
import { useRef, useState, type ReactNode } from "react";
import type { Field as Column, Place, Ref, Value } from "@climbos/crm";
import { moment, parts } from "@/lib/dates";
import { bareLink, blank, cash, fromWords, isMoney, isPlace, isRef, placeWords, safeLink, words } from "@/lib/values";
import { Avatar, Button, cx, Field, frame, Icon, IconButton, Popover, TextArea, Tip } from "./kit";
import { Combobox, Dot, MultiCombobox } from "./combobox";
import { DateField, TimeField } from "./date";
import { MemberPick, RecordPick, useLookup } from "./lookup";

type Shape = Pick<Column, "label" | "type" | "choices" | "to">;
/** Copies in one click. The text is always all there. */
export function CopyValue({ text, label, children }: { text: string; label: string; children?: ReactNode }) {
  const [done, setDone] = useState(false);
  return <span className="inline-flex min-w-0 items-center gap-0.5">{children ?? <span className="truncate">{text}</span>}<button type="button" aria-label={done ? "Copied" : `Copy ${label}`} onClick={(e) => { e.stopPropagation(); void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1600); }); }} className="grid size-6 shrink-0 place-items-center rounded-tiny text-fg-3 hover:bg-hover hover:text-fg"><Icon name={done ? "check" : "copy"} size={11} className={done ? "text-sage" : ""} /></button><span role="status" className="sr-only">{done ? "Copied" : ""}</span></span>;
}
export const Chip = ({ text, color }: { text: string; color?: string }) => <span className="inline-flex h-5.5 max-w-full items-center gap-1.5 rounded-chip bg-hover px-2 text-meta">{color && <Dot color={color} />}<span className="truncate">{text}</span></span>;

/** One line, as it stands in a table or a list of fields. */
export function ShowValue({ field, value: v, all }: { field: Shape; value: Value | undefined; /** Every address in full instead of the first and how many more. */ all?: boolean }) {
  const { members, open } = useLookup();
  if (blank(v)) return null;
  const choice = (x: string) => { const c = field.choices?.find((k) => k.value === x); return <Chip key={x} text={c?.label ?? x} color={c?.color ?? "gray"} />; };
  switch (field.type) {
    case "emails": case "phones": { const list = Array.isArray(v) ? v : [String(v)]; return all ? <span className="flex min-w-0 flex-col">{list.map((x) => <CopyValue key={x} text={x} label={x} />)}</span> : <span className="flex min-w-0 items-center gap-1"><CopyValue text={list[0]!} label={list[0]!} />{list.length > 1 && <Tip text={list.slice(1).join(", ")}><span className="shrink-0 text-meta text-fg-3">+{list.length - 1}</span></Tip>}</span>; }
    case "link": { const href = safeLink(String(v)); return <span className="flex min-w-0 items-center"><CopyValue text={String(v)} label={field.label.toLowerCase()}><span className="truncate">{bareLink(String(v))}</span></CopyValue>{href && <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${bareLink(String(v))}`} onClick={(e) => e.stopPropagation()} className="grid size-6 shrink-0 place-items-center rounded-tiny text-fg-3 hover:bg-hover hover:text-fg"><Icon name="arrow-up-right" size={10} /></a>}</span>; }
    case "money": return <span className="truncate tabular-nums">{isMoney(v) ? cash(v.amount, v.currency) : String(v)}</span>;
    case "number": return <span className="truncate tabular-nums">{Number(v).toLocaleString()}</span>;
    case "rating": return <span role="img" aria-label={`${v} of 5`} className="flex gap-0.5 text-amber">{Array.from({ length: 5 }, (_, n) => <Icon key={n} name="star" size={11} className={n < Number(v) ? "" : "text-fg-3 opacity-40"} />)}</span>;
    case "yes": return <Icon name="check" size={12} label="Yes" className="text-sage" />;
    case "choice": return choice(String(v));
    case "choices": { const list = v as string[]; return <span className={cx("flex min-w-0 gap-1", all && "flex-wrap")}>{(all ? list : list.slice(0, 2)).map(choice)}{!all && list.length > 2 && <span className="self-center text-meta text-fg-3">+{list.length - 2}</span>}</span>; }
    case "record": return isRef(v) ? <button type="button" onClick={(e) => { e.stopPropagation(); open(v.kind, v.id); }} className="truncate rounded-tiny text-left underline decoration-line-3 underline-offset-3 hover:decoration-fg-3">{v.title || "No name"}</button> : null;
    case "member": { const m = members?.find((x) => x.id === v); return <span className="flex min-w-0 items-center gap-1.5"><Avatar name={m?.title ?? "?"} size={20} /><span className="truncate">{m?.title ?? (members ? "Someone who left" : "…")}</span></span>; }
    case "place": return <span className="truncate">{isPlace(v) ? placeWords(v) : String(v)}</span>;
    case "long": return <span className={all ? "whitespace-pre-wrap break-words" : "truncate"}>{String(v)}</span>;
    default: return <span className="truncate tabular-nums">{words(field, v)}</span>;
  }
}

const PLACE: [keyof Place, string][] = [["street", "Street"], ["city", "City"], ["state", "State or region"], ["postcode", "Postcode"], ["country", "Country"]];
/** Changes one value where it stands. `then` says where the person goes next: Enter moves down, Tab moves right. */
export function EditValue({ field, value, onSave, onCancel, start }: { field: Shape; value: Value | undefined; onSave: (v: Value, then?: "down" | "right" | "left") => void; onCancel: () => void; /** What they typed to start. */ start?: string }) {
  const { members } = useLookup(), anchor = useRef<HTMLSpanElement>(null), finished = useRef(false);
  const [text, setText] = useState(start ?? (isMoney(value) ? String(value.amount) : blank(value) ? "" : Array.isArray(value) ? "" : String(value))), [wrong, setWrong] = useState(false);
  const [list, setList] = useState<string[]>(Array.isArray(value) ? value : []), [place, setPlace] = useState<Place>(isPlace(value) ? value : { street: "", city: "", state: "", postcode: "", country: "" });
  const save = (v: Value, then?: "down" | "right" | "left") => { if (finished.current) return; finished.current = true; onSave(v, then); }, cancel = () => { if (finished.current) return; finished.current = true; onCancel(); };
  const typed = (then?: "down" | "right" | "left") => { if (finished.current) return; const v = fromWords(field, text, value); if (v === undefined) { if (then) setWrong(true); else cancel(); } else save(v, then); };
  switch (field.type) {
    case "text": case "number": case "money": case "rating": case "link":
      return <input autoFocus aria-label={field.label} aria-invalid={wrong || undefined} title={wrong ? "That doesn’t fit here" : undefined} value={text} inputMode={field.type === "number" || field.type === "money" || field.type === "rating" ? "decimal" : undefined} onFocus={(e) => { if (start === undefined) e.target.select(); }} onChange={(e) => { setText(e.target.value); setWrong(false); }} onBlur={() => typed()}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") { e.preventDefault(); typed("down"); } if (e.key === "Tab") { e.preventDefault(); typed(e.shiftKey ? "left" : "right"); } if (e.key === "Escape") { e.preventDefault(); cancel(); } }} className={cx(frame, "!h-full min-h-8 !px-2", wrong && "!border-red", (field.type === "number" || field.type === "money") && "text-right tabular-nums")} />;
    case "yes": return <span onKeyDown={(e) => e.stopPropagation()}><Button size="small" autoFocus onClick={() => save(value !== true)}>{value === true ? "Set to no" : "Set to yes"}</Button></span>;
    case "date": return <DateField open label={field.label} value={typeof value === "string" ? value.slice(0, 10) : null} onChange={(d) => save(d)} onClose={() => setTimeout(cancel)} quick="future" className="w-full min-w-35" />;
    case "choice": return <Combobox open label={field.label} value={typeof value === "string" ? value : null} options={(field.choices ?? []).map((c) => ({ id: c.value, title: c.label, color: c.color }))} onChange={(v) => save(v)} onClose={() => setTimeout(cancel)} clearable className="w-full" />;
    case "member": return <MemberPick open label={field.label} value={typeof value === "string" ? value : null} onChange={(v) => save(v)} onClose={() => setTimeout(cancel)} className="w-full" />;
    case "record": return <RecordPick open label={field.label} kind={field.to ?? "company"} value={isRef(value) ? value : null} onChange={(v) => save(v)} onClose={() => setTimeout(cancel)} className="w-full" />;
    case "choices": return <MultiCombobox open label={field.label} value={list} options={(field.choices ?? []).map((c) => ({ id: c.value, title: c.label, color: c.color }))} onChange={setList} onClose={() => setTimeout(() => save(list))} className="w-full" />;
  }
  const done = field.type === "time" ? null : (
    <div className="flex justify-end gap-2"><Button size="small" onClick={cancel}>Cancel</Button><Button size="small" kind="primary" onClick={() => save(field.type === "long" ? text.trim() || null : field.type === "place" ? place : list.map((x) => x.trim()).filter(Boolean))}>Save</Button></div>
  );
  return (
    <span ref={anchor} className="block h-full w-full" onKeyDown={(e) => e.stopPropagation()}>
      <Popover open label={field.label} anchor={anchor} width={320} onOpenChange={(o) => { if (!o) cancel(); }}>
        <div className="flex flex-col gap-2" onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save(field.type === "long" ? text.trim() || null : field.type === "place" ? place : list.filter(Boolean)); }}>
          {field.type === "long" && <TextArea label={field.label} value={text} onChange={setText} rows={5} autoFocus />}
          {field.type === "place" && PLACE.map(([k, label], n) => <Field key={k} focus={!n} label={label} placeholder={label} value={place[k]} onChange={(v) => setPlace({ ...place, [k]: v })} />)}
          {(field.type === "emails" || field.type === "phones") && <>
            {[...list, ...(list.length ? [] : [""])].map((x, n) => <div key={n} className="flex items-center gap-1"><Field focus={n === Math.max(0, list.length - 1)} label={`${field.label} ${n + 1}`} value={x} onChange={(v) => setList(Object.assign([...(list.length ? list : [""])], { [n]: v }))} />{n > 0 && <IconButton name="arrow-up" title="Make it the main one" kind="ghost" onClick={() => setList([x, ...list.filter((_, i) => i !== n)])} />}{list.length > 0 && <IconButton name="xmark" title="Remove" kind="ghost" onClick={() => setList(list.filter((_, i) => i !== n))} />}</div>)}
            <button type="button" onClick={() => setList([...(list.length ? list : [""]), ""])} className="self-start rounded-tiny text-sage hover:underline">Add another</button>
          </>}
          {field.type === "time" && <TimeEdit value={typeof value === "string" ? value : null} label={field.label} onSave={(v) => save(v)} onCancel={cancel} />}
          {done}{!members && null}
        </div>
      </Popover>
    </span>
  );
}
function TimeEdit({ value, label, onSave, onCancel }: { value: string | null; label: string; onSave: (v: string | null) => void; onCancel: () => void }) {
  const [p, setP] = useState(value ? parts(value) : { day: "", time: "09:00" });
  return <><div className="flex gap-2"><DateField label={label} value={p.day || null} onChange={(d) => setP({ ...p, day: d ?? "" })} quick="future" className="flex-1" /><TimeField label={`${label}, time`} value={p.time} onChange={(t) => setP({ ...p, time: t ?? "09:00" })} /></div><div className="flex justify-end gap-2"><Button size="small" onClick={onCancel}>Cancel</Button><Button size="small" kind="primary" onClick={() => onSave(p.day ? moment(p.day, p.time) : null)}>Save</Button></div></>;
}
/** What to send to the customer list: a record goes by its id. */
export const sendable = (v: Value): Value => (isRef(v) ? (v as Ref).id : v);
