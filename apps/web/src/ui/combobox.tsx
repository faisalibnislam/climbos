"use client";
// Choosing from a long list, with search and, where it makes sense, making a new one on the spot.
import { Combobox as Base } from "@base-ui/react/combobox";
import { useEffect, useMemo, useRef, useState } from "react";
import { Avatar, cx, frame, Icon, item, look, popup, type IconName } from "./kit";

export type Option = { id: string; title: string; note?: string; icon?: IconName; color?: string; /** A name, or a picture's address. */ avatar?: string; group?: string };
type Shared = {
  label: string; options: Option[] | undefined; /** Answers from the server as they type. */ onSearch?: (text: string) => void; /** Makes one and answers its id. */ onCreate?: (text: string) => Promise<string>; /** "company" */ createWord?: string;
  placeholder?: string; className?: string; disabled?: boolean; open?: boolean; onClose?: () => void;
};
const NEW = "\u0000new", say = (e: unknown) => (e instanceof Error && e.message ? e.message : "That didn’t work. Try again.");
export const Dot = ({ color }: { color: string }) => <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: dotColor(color) }} />;
/** The colours a choice can have, by the names the customer list uses. */
export const COLORS = ["green", "turquoise", "sky", "blue", "purple", "pink", "red", "orange", "yellow", "gray"] as const;
export const dotColor = (c: string) => ({ green: "#6aa84f", turquoise: "#2fa69a", sky: "#4aa3d4", blue: "#3f6fd1", purple: "#8a5fd0", pink: "#cf5c9f", red: "#cf4a4a", orange: "#d97a2b", yellow: "#c99f1a", gray: "#8b8f87" })[c] ?? (/^#[\da-f]{3,8}$/i.test(c) ? c : "#8b8f87");

function Face({ o }: { o: Option }) { return o.avatar ? <Avatar name={o.title} src={/^(https?:|\/)/.test(o.avatar) ? o.avatar : null} size={18} /> : o.color ? <Dot color={o.color} /> : o.icon ? <Icon name={o.icon} size={13} className="text-fg-2" /> : null; }

function useList({ options, onSearch, onCreate, createWord }: Pick<Shared, "options" | "onSearch" | "onCreate" | "createWord">) {
  const [text, setText] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), search = useRef(onSearch), known = useRef(new Map<string, Option>());
  useEffect(() => { search.current = onSearch; });
  useEffect(() => { if (!search.current) return; const t = setTimeout(() => search.current?.(text.trim()), text ? 200 : 0); return () => clearTimeout(t); }, [text]);
  for (const o of options ?? []) known.current.set(o.id, o);
  const t = text.trim(), q = t.toLowerCase();
  const found = useMemo(() => (options ?? []).filter((o) => onSearch || !q || `${o.title} ${o.note ?? ""}`.toLowerCase().includes(q)).slice(0, 300), [options, q, Boolean(onSearch)]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = onCreate && t && !found.some((o) => o.title.toLowerCase() === q) ? [...found, { id: NEW, title: busy ? "Creating…" : `Create ${createWord ?? ""} “${t}”`.replace("  ", " "), icon: "plus" as const }] : found;
  const create = async (then: (id: string) => void) => { if (busy || !onCreate) return; setBusy(true); setError(null); try { const id = await onCreate(t); known.current.set(id, { id, title: t }); then(id); setText(""); } catch (e) { setError(say(e)); } finally { setBusy(false); } };
  return { text, setText, shown, error, create, of: (id: string): Option => known.current.get(id) ?? { id, title: id === NEW ? "" : "…" } };
}
function Rows({ loading, text, error, has }: { loading: boolean; text: string; error: string | null; has: boolean }) {
  return (
    <>
      {error && <p role="alert" className="px-2 py-1.5 text-meta text-red">{error}</p>}
      {!has && <p className="px-2 py-1.5 text-fg-2">{loading ? "Loading…" : text.trim() ? `No match for “${text.trim()}”` : "Nothing to choose yet"}</p>}
      <Base.List className="max-h-64 overflow-y-auto">
        {(o: Option) => <Base.Item key={o.id} value={o.id} className={item}><Face o={o} /><span className="min-w-0 flex-1"><span className="block truncate">{o.title}</span>{o.note && <span className="block truncate text-meta text-fg-2">{o.note}</span>}</span><Base.ItemIndicator><Icon name="check" size={12} className="text-sage" /></Base.ItemIndicator></Base.Item>}
      </Base.List>
    </>
  );
}

export function Combobox({ label, value, options, onChange, clearable, placeholder = "Choose", className, disabled, open: first, onClose, shown: known, ...rest }: Shared & { value: string | null; onChange: (id: string | null) => void; clearable?: boolean; /** The chosen one, when it may not be in the list yet. */ shown?: Option }) {
  const [open, setOpen] = useState(Boolean(first)), l = useList({ options, ...rest }), chosen = value ? (known?.id === value ? known : l.of(value)) : null;
  const shut = (o: boolean) => { setOpen(o); if (!o) { l.setText(""); onClose?.(); } };
  return (
    <div className={cx("relative inline-flex max-w-full", className ?? "w-55")}>
      <Base.Root items={l.shown} filter={null} value={value} open={open} onOpenChange={shut} disabled={disabled} autoHighlight inputValue={l.text} onInputValueChange={l.setText} itemToStringLabel={(id: string) => l.of(id).title}
        onValueChange={(id, e) => { if (id === NEW) { e.cancel(); void l.create((made) => { onChange(made); shut(false); }); } else if (id) onChange(id as string); }}>
        <Base.Trigger aria-label={label} className={cx(look({}), "w-full !justify-between active:scale-100", clearable && value && "!pr-8")}><span className="flex min-w-0 items-center gap-2">{chosen ? <><Face o={chosen} /><span className="truncate">{chosen.title}</span></> : <span className="truncate font-normal text-fg-2">{placeholder}</span>}</span>{!(clearable && value) && <Icon name="chevron-down" size={10} className="text-fg-3" />}</Base.Trigger>
        <Base.Portal><Base.Positioner sideOffset={4} align="start" collisionPadding={8} className="z-60"><Base.Popup aria-label={label} className={cx(popup, "min-w-(--anchor-width) max-w-90 !overflow-hidden")}>
          <Base.Input aria-label={`Find in ${label}`} placeholder="Type to find" className={cx(frame, "mb-1 h-8")} /><Rows loading={options === undefined} text={l.text} error={l.error} has={l.shown.length > 0} />
        </Base.Popup></Base.Positioner></Base.Portal>
      </Base.Root>
      {clearable && value && !disabled && <button type="button" aria-label={`Clear ${label}`} onClick={() => onChange(null)} className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-tiny text-fg-3 hover:bg-hover hover:text-fg"><Icon name="xmark" size={10} /></button>}
    </div>
  );
}

export function MultiCombobox({ label, value, options, onChange, placeholder = "Choose", className, disabled, open: first, onClose, known = [], ...rest }: Shared & { value: string[]; onChange: (ids: string[]) => void; known?: Option[] }) {
  const [open, setOpen] = useState(Boolean(first)), l = useList({ options, ...rest }), anchor = useRef<HTMLDivElement>(null), of = (id: string) => known.find((k) => k.id === id) ?? l.of(id);
  return (
    <Base.Root multiple items={l.shown} filter={null} value={value} open={open} onOpenChange={(o) => { setOpen(o); if (!o) onClose?.(); }} disabled={disabled} autoHighlight inputValue={l.text} onInputValueChange={l.setText} itemToStringLabel={(id: string) => of(id).title}
      onValueChange={(ids, e) => { const list = ids as string[]; if (list.includes(NEW)) { e.cancel(); void l.create((made) => onChange([...value, made])); } else { onChange(list); l.setText(""); } }}>
      <Base.Chips ref={anchor} className={cx(frame, "flex min-h-8 flex-wrap items-center gap-1 !px-1.5 py-1 focus-within:border-sage focus-within:ring-3 focus-within:ring-sage/20", className)}>
        {value.map((id) => { const o = of(id); return <Base.Chip key={id} aria-label={o.title} className="flex h-5.5 max-w-full items-center gap-1.5 rounded-chip bg-hover pl-2 pr-0.5 text-meta outline-none data-highlighted:bg-press"><Face o={o} /><span className="truncate">{o.title}</span><Base.ChipRemove aria-label={`Remove ${o.title}`} className="grid size-4.5 place-items-center rounded-tiny text-fg-3 hover:text-fg"><Icon name="xmark" size={9} /></Base.ChipRemove></Base.Chip>; })}
        <Base.Input aria-label={label} placeholder={value.length ? "" : placeholder} className="h-5.5 min-w-16 flex-1 bg-transparent px-1.5 text-ui outline-none placeholder:text-fg-2" />
      </Base.Chips>
      <Base.Portal><Base.Positioner anchor={anchor} sideOffset={4} align="start" collisionPadding={8} className="z-60"><Base.Popup aria-label={label} className={cx(popup, "min-w-(--anchor-width) max-w-90 !overflow-hidden")}><Rows loading={options === undefined} text={l.text} error={l.error} has={l.shown.length > 0} /></Base.Popup></Base.Positioner></Base.Portal>
    </Base.Root>
  );
}
