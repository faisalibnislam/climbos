"use client";
// climbOS controls, drawn as in the Mac app.
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog } from "@base-ui/react/dialog";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Select as BaseSelect } from "@base-ui/react/select";
import { Slider as BaseSlider } from "@base-ui/react/slider";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { Tooltip } from "@base-ui/react/tooltip";
import Link from "next/link";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { projectHref, useBelongsTo } from "@/lib/where";
import { icons, type IconName } from "./icons";
import { useCalled } from "@/lib/use-called";
export type { IconName };

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export function Icon({ name, size = 16, className, label }: { name: IconName; size?: number; className?: string; label?: string }) {
  const [box, d] = icons[name];
  return <svg width={size} height={size} viewBox={box} fill="currentColor" className={cx("shrink-0", className)} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}><path d={d} /></svg>;
}

type Kind = "primary" | "secondary" | "ghost" | "destructive";
type Look = { kind?: Kind; size?: "small" | "regular" | "large"; icon?: IconName };
const kinds: Record<Kind, string> = {
  primary: "bg-lime text-lime-ink shadow-xs hover:bg-lime-hover", secondary: "border border-line-2 bg-surface text-fg shadow-xs hover:border-line-3 hover:bg-surface-2",
  ghost: "text-fg-2 hover:bg-hover hover:text-fg active:bg-press", destructive: "bg-red text-surface shadow-xs",
};
const sizes = { small: "h-7 px-2.5", regular: "h-9 px-3.5", large: "h-10 px-4" };
const look = ({ kind = "secondary", size = "regular" }: Look) => cx("inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-control text-ui font-medium active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45", kinds[kind], sizes[size]);

export function Button({ kind, size, icon, className, children, type = "button", ...p }: Look & ComponentProps<"button">) {
  return <button type={type} data-main={kind === "primary" || undefined} className={cx(look({ kind, size }), className)} {...p}>{icon && <Icon name={icon} size={13} />}{children}</button>;
}
export function ButtonLink({ kind, size, icon, className, children, ...p }: Look & ComponentProps<typeof Link>) {
  return <Link data-main={kind === "primary" || undefined} className={cx(look({ kind, size }), className)} {...p}>{icon && <Icon name={icon} size={13} />}{children}</Link>;
}
export function Tip({ text, children }: { text: string; children: React.ReactElement }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={children} />
      <Tooltip.Portal><Tooltip.Positioner sideOffset={6}><Tooltip.Popup className="pop max-w-64 rounded-chip bg-lime-ink px-2 py-1 text-meta text-white shadow-md">{text}</Tooltip.Popup></Tooltip.Positioner></Tooltip.Portal>
    </Tooltip.Root>
  );
}
export function IconButton({ name, title, kind = "secondary", className, ...p }: { name: IconName; title: string; kind?: Kind } & Omit<ComponentProps<"button">, "name">) {
  return <Tip text={title}><button type="button" aria-label={title} className={cx(look({ kind }), "w-9 !px-0", className)} {...p}><Icon name={name} size={14} /></button></Tip>;
}
export const textLink = "rounded-tiny text-sage hover:underline underline-offset-2";
/** A link inside a sentence, where color alone doesn't set it apart. */
export const inlineLink = "rounded-tiny text-sage underline underline-offset-2";

const frame = "w-full max-w-full rounded-control border border-line-3 bg-surface px-3 text-ui text-fg outline-none placeholder:text-fg-3 focus:border-sage focus:ring-3 focus:ring-sage/20 disabled:opacity-55";
/** On a slow connection people type before the page's code has loaded. This picks up what is already there. */
function useTypedEarly(ref: { current: HTMLInputElement | HTMLTextAreaElement | null }, value: string, onChange: (v: string) => void) {
  const first = useRef({ value, onChange });
  useEffect(() => { const typed = ref.current?.value; if (typed !== undefined && typed !== first.current.value) first.current.onChange(typed); }, [ref]);
}
export function Field({ label, value, onChange, height = "h-9", className, focus, ...p }: { label: string; value: string; onChange: (v: string) => void; height?: string; focus?: boolean } & Omit<ComponentProps<"input">, "value" | "onChange" | "height">) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (focus) ref.current?.focus(); }, [focus]);
  useTypedEarly(ref, value, onChange);
  return <input ref={ref} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={cx(frame, height, className)} autoComplete="off" {...p} />;
}
export function TextArea({ label, value, onChange, className, ...p }: { label: string; value: string; onChange: (v: string) => void } & Omit<ComponentProps<"textarea">, "value" | "onChange">) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useTypedEarly(ref, value, onChange);
  return <textarea ref={ref} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} rows={3} className={cx(frame, "block resize-none py-2", className)} {...p} />;
}
/** The number someone typed, with a point or a comma for decimals: "1,5" is 1.5 and "1,500" is 1500. Null when it isn't one. */
export function readNumber(typed: string): number | null {
  let t = typed.replace(/[^\d.,]/g, "");
  if (!/\d/.test(t)) return null;
  const comma = t.lastIndexOf(","), point = t.lastIndexOf(".");
  if (comma > point && (point >= 0 || (t.indexOf(",") === comma && !/^[1-9]\d{0,2},\d{3}$/.test(t)))) t = t.replace(/\./g, "").replace(",", ".");
  const n = Number(t.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}
/**
 * A whole or decimal number. The whole of it is selected when the field is entered, so typing replaces it. A number under the least becomes the least when the person leaves.
 * One above the most is never taken: a limit that nobody typed could cost a lot. The field says so and keeps what was typed until it is changed.
 */
export function NumberField({ label, value, onChange, min, max, prefix, className, live, onWrong }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; prefix?: string; className?: string; /** Tells each number that fits while it is typed, where the page around it changes with it: a button that moves as the field is left is missed by the finger. */ live?: boolean; /** Told why the number can't be taken, and null once it can. For a form whose button waits for it. */ onWrong?: (why: string | null) => void }) {
  const [typed, setTyped] = useState<{ text: string; /** What stood when the field was left with a number that isn't taken. */ left?: number } | null>(null), [entered, setEntered] = useState(0), input = useRef<HTMLInputElement | null>(null), before = useRef(value), byMouse = useRef(false);
  const said = (n: number) => `${prefix ?? ""}${n.toLocaleString("en-US", { maximumFractionDigits: 6 })}`, tooMuch = (text: string) => (readNumber(text) ?? 0) > max;
  // Set from elsewhere meanwhile, such as with another kind of test: what was refused is out of date.
  const now = typed?.left !== undefined && typed.left !== value ? null : typed, wrong = now && tooMuch(now.text) ? `At most ${said(max)}` : null, tell = useRef(onWrong);
  tell.current = onWrong;
  useEffect(() => { tell.current?.(wrong); }, [wrong]);
  useEffect(() => () => tell.current?.(null), []);
  // After the comma is gone from it: a changed text loses its selection, except in Safari.
  useLayoutEffect(() => { if (entered) input.current?.select(); }, [entered]);
  const change = (text: string) => { setTyped({ text }); const n = readNumber(text); if (live && n !== null && n >= min) { const to = n > max ? before.current : n; if (to !== value) onChange(to); } };
  const done = () => { if (!now) return setTyped(null); if (tooMuch(now.text)) return setTyped({ text: now.text, left: value }); const n = readNumber(now.text); if (n !== null) onChange(Math.max(min, n)); setTyped(null); };
  const field = <Field label={label} inputMode="decimal" aria-invalid={wrong ? true : undefined} value={now?.text ?? said(value)} onChange={change} onBlur={done}
    onFocus={(e) => { input.current = e.currentTarget; before.current = value; setTyped({ text: now?.text ?? String(value) }); setEntered((n) => n + 1); }}
    // The mouse puts its caret in only after the field was entered, and Safari as late as when the button is let go, so the click that enters it selects once more. The next one is for a place in the number.
    onMouseDown={(e) => { byMouse.current = document.activeElement !== e.currentTarget; }} onMouseUp={(e) => { const f = e.currentTarget, some = f.selectionEnd! - f.selectionStart!; if (byMouse.current && (!some || some === f.value.length)) { e.preventDefault(); f.select(); } byMouse.current = false; }}
    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} className={cx("!w-24 text-right tabular-nums", wrong && "!border-amber", className)} />;
  return <span className="inline-flex flex-col items-end gap-1">{field}{wrong && <span role="alert" className="max-w-44 text-right text-meta text-amber">{wrong}{now!.left !== undefined && !onWrong && `. It is still ${said(value)}.`}</span>}</span>;
}
export function Search({ value, onChange, placeholder, className, ...p }: { value: string; onChange: (v: string) => void; placeholder: string } & Omit<ComponentProps<"input">, "value" | "onChange" | "height">) {
  return (
    <div className={cx("relative", className)}>
      <Icon name="magnifying-glass" size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-fg-3" />
      <Field label={placeholder} placeholder={placeholder} value={value} onChange={onChange} className="!border-line-2 !pl-8 !pr-8 placeholder:text-fg-2" onKeyDown={(e) => { if (e.key === "Escape") onChange(""); }} {...p} />
      {value && <button type="button" aria-label="Clear search" onClick={() => onChange("")} className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-tiny text-fg-2 after:absolute after:-inset-1.5 hover:bg-hover"><Icon name="xmark" size={11} /></button>}
    </div>
  );
}

const popup = "pop z-50 max-h-(--available-height) overflow-y-auto rounded-card bg-surface p-1 text-ui text-fg shadow-md outline-none";
const item = "flex min-h-8 w-full cursor-default select-none items-center gap-2 rounded-chip px-2 py-1 outline-none data-highlighted:bg-hover data-disabled:opacity-45";
export function Select<T extends string | number>({ label, value, options, title, best, note, onChange, className, disabled }: { label: string; value: T; options: readonly T[]; title: (v: T) => string; /** The choice for whoever isn’t sure. The list says so beside it. */ best?: T; /** A line under each choice in the list. */ note?: (v: T) => string; onChange: (v: T) => void; className?: string; disabled?: boolean }) {
  return (
    <BaseSelect.Root value={value} onValueChange={(v) => { if (v !== null) onChange(v as T); }} disabled={disabled}>
      <BaseSelect.Trigger aria-label={label} className={cx(look({}), "max-w-full !justify-between active:scale-100", className ?? "w-55")}>
        <span className="truncate">{title(value)}</span><Icon name="chevron-down" size={10} className="text-fg-3" />
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner sideOffset={4} alignItemWithTrigger={false} className="z-50">
          <BaseSelect.Popup aria-label={label} className={cx(popup, "min-w-(--anchor-width) max-h-[min(360px,var(--available-height))] overflow-y-auto", "max-w-(--available-width)", note && "w-80")}>
            {options.map((o) => <BaseSelect.Item key={o} value={o} className={cx(item, note && "!h-auto py-1.5")}>{note ? <span className="min-w-0 flex-1"><BaseSelect.ItemText className="block">{title(o)}</BaseSelect.ItemText><span className="block text-caption text-fg-2">{note(o)}</span></span> : <BaseSelect.ItemText className="flex-1">{title(o)}{o === best && <span className="text-fg-2"> (recommended)</span>}</BaseSelect.ItemText>}<BaseSelect.ItemIndicator><Icon name="check" size={12} className="text-sage" /></BaseSelect.ItemIndicator></BaseSelect.Item>)}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
/** A list to tick several things in. It always keeps at least one, and at most `most`. */
export function Picks<T extends string>({ label, value, options, title, note, onChange, most, className, disabled }: { label: string; value: readonly T[]; options: readonly T[]; title: (v: T) => string; note?: (v: T) => string; onChange: (v: T[]) => void; most?: number; className?: string; disabled?: boolean }) {
  const shown = value.length === 1 ? title(value[0]!) : value.length === 2 ? `${title(value[0]!)} and ${title(value[1]!)}` : `${title(value[0]!)} and ${value.length - 1} more`;
  return (
    <BaseSelect.Root multiple value={[...value]} onValueChange={(v) => { const next = options.filter((o) => (v as T[]).includes(o)); if (next.length && (!most || next.length <= most)) onChange(next); }} disabled={disabled}>
      <BaseSelect.Trigger aria-label={label} className={cx(look({}), "max-w-full !justify-between active:scale-100", className ?? "w-55")}>
        <span className="truncate">{shown}</span><Icon name="chevron-down" size={10} className="text-fg-3" />
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner sideOffset={4} alignItemWithTrigger={false} className="z-50">
          <BaseSelect.Popup aria-label={label} className={cx(popup, "min-w-(--anchor-width) max-h-[min(360px,var(--available-height))] overflow-y-auto", "max-w-(--available-width)", note && "w-80")}>
            {options.map((o) => {
              const on = value.includes(o), full = Boolean(most && !on && value.length >= most);
              return (
                <BaseSelect.Item key={o} value={o} disabled={full} className={cx(item, note && "!h-auto py-1.5")}>
                  <span aria-hidden className={cx("grid size-4 shrink-0 place-items-center rounded-tiny border", on ? "border-leaf bg-leaf text-surface" : "border-line-3 bg-surface")}>{on && <Icon name="check" size={10} />}</span>
                  {note ? <span className="min-w-0 flex-1"><BaseSelect.ItemText className="block">{title(o)}</BaseSelect.ItemText><span className="block text-caption text-fg-2">{note(o)}</span></span> : <BaseSelect.ItemText className="flex-1">{title(o)}</BaseSelect.ItemText>}
                </BaseSelect.Item>
              );
            })}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
export type Choice = { title: string; /** A line under it. */ note?: string; icon?: IconName; /** The one in use now. */ on?: boolean; onClick: () => void; danger?: boolean; disabled?: boolean } | null;
export function Menu({ trigger, items, align = "end", wide }: { trigger: React.ReactElement; items: Choice[]; align?: "start" | "end"; /** Room for a sentence in each line, whatever the size of what opens it. */ wide?: boolean }) {
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal><BaseMenu.Positioner sideOffset={4} align={align} className="z-50"><BaseMenu.Popup className={cx(popup, "max-w-(--available-width)", wide ? "w-76" : "min-w-44")}>
        {items.map((c, n) => c === null ? <div key={n} className="my-1 h-px bg-line-2" /> : <BaseMenu.Item key={n} onClick={c.onClick} disabled={c.disabled} className={cx(item, c.danger && "text-red")}>{c.icon && <Icon name={c.icon} size={13} className={c.danger ? "" : "text-fg-2"} />}{c.on === undefined ? c.title : <><span className="min-w-0 flex-1 break-words">{c.title}{c.note && <span className="block text-meta text-fg-2">{c.note}</span>}</span>{c.on && <Icon name="check" size={12} label="In use" className="shrink-0 text-sage" />}</>}</BaseMenu.Item>)}
      </BaseMenu.Popup></BaseMenu.Positioner></BaseMenu.Portal>
    </BaseMenu.Root>
  );
}
export function Switch({ label, on, onChange, disabled }: { label: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <BaseSwitch.Root aria-label={label} checked={on} onCheckedChange={onChange} disabled={disabled} className="relative flex h-5 w-9 shrink-0 items-center rounded-full bg-line-3 transition-colors data-checked:bg-leaf disabled:opacity-45">
      <BaseSwitch.Thumb className="block size-4 translate-x-0.5 rounded-full bg-white shadow-sm transition-transform duration-150 data-checked:translate-x-4.5" />
    </BaseSwitch.Root>
  );
}
export function Slider({ label, value, min = 0, max, onChange, onDone, className, disabled, valueText }: { label: string; value: number; min?: number; max: number; onChange: (v: number) => void; onDone?: (v: number) => void; className?: string; disabled?: boolean; valueText?: string }) {
  return (
    <BaseSlider.Root value={value} min={min} max={Math.max(max, min + 1)} onValueChange={(v) => onChange(v as number)} onValueCommitted={(v) => onDone?.(v as number)} disabled={disabled} className={cx("data-disabled:opacity-45", className)}>
      <BaseSlider.Control className="flex h-8 touch-none select-none items-center"><BaseSlider.Track className="h-1 w-full rounded-full bg-press">
        <BaseSlider.Indicator className="rounded-full bg-leaf" />
        <BaseSlider.Thumb getAriaLabel={() => label} getAriaValueText={valueText ? () => valueText : undefined} className="size-4 rounded-full border border-line-3 bg-white shadow-sm focus-visible:outline-2 focus-visible:outline-sage" />
      </BaseSlider.Track></BaseSlider.Control>
    </BaseSlider.Root>
  );
}
export function Check({ label, on, onChange, note }: { label: string; on: boolean; onChange: (v: boolean) => void; note?: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} onClick={() => onChange(!on)} className="flex w-full items-start gap-2.5 rounded-chip py-1 text-left">
      <span className={cx("mt-0.5 grid size-4 shrink-0 place-items-center rounded-tiny border", on ? "border-leaf bg-leaf text-surface" : "border-line-3 bg-surface")}>{on && <Icon name="check" size={10} />}</span>
      <span><span className="block text-ui text-fg">{label}</span>{note && <span className="block text-meta text-fg-2">{note}</span>}</span>
    </button>
  );
}
export function Radios<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; title: string; note: string }[]; onChange: (v: T) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (by: number) => { const n = (options.findIndex((o) => o.id === value) + by + options.length) % options.length; onChange(options[n]!.id); refs.current[n]?.focus(); };
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-col gap-1">
      {options.map((o, n) => (
        <button key={o.id} ref={(e) => { refs.current[n] = e; }} type="button" role="radio" aria-checked={o.id === value} tabIndex={o.id === value ? 0 : -1} onClick={() => onChange(o.id)}
          onKeyDown={(e) => { const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]; if (by) { e.preventDefault(); move(by); } }} className="flex items-start gap-2.5 rounded-chip py-1.5 text-left">
          <span className={cx("mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border", o.id === value ? "border-leaf bg-leaf" : "border-line-3 bg-surface")}>{o.id === value && <span className="size-1.5 rounded-full bg-white" />}</span>
          <span><span className="block font-medium text-fg">{o.title}</span><span className="block text-meta text-fg-2">{o.note}</span></span>
        </button>
      ))}
    </div>
  );
}

/** The tile an arrow key moves to, wrapping around; with none picked (at is -1), forward goes to the first and back to the last. */
export const tileStep = (at: number, by: number, n: number) => (at < 0 ? (by > 0 ? 0 : n - 1) : (at + by + n) % n);
/** Choices drawn as cards side by side, each with an icon, for picks that shape the whole page. */
export function Tiles<T extends string>({ label, value, options, onChange, columns = 2, low }: { label: string; value: T; options: { id: T; title: string; note: string; icon: IconName }[]; onChange: (v: T) => void; columns?: 2 | 3; /** Less air, for many of them: three beside each other where the page has room, two on a tablet and one on a phone. */ low?: boolean }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (by: number) => { const n = tileStep(options.findIndex((o) => o.id === value), by, options.length); onChange(options[n]!.id); refs.current[n]?.focus(); };
  return (
    <div role="radiogroup" aria-label={label} className={cx("grid", low ? "gap-2 @min-[480px]/page:grid-cols-2 @min-[720px]/page:grid-cols-3" : cx("gap-2.5", columns === 3 ? "sm:grid-cols-3 @max-[640px]/page:grid-cols-1" : "sm:grid-cols-2"))}>
      {options.map((o, n) => {
        const on = o.id === value;
        return (
          <button key={o.id} ref={(e) => { refs.current[n] = e; }} type="button" role="radio" aria-checked={on} tabIndex={on || (n === 0 && !options.some((x) => x.id === value)) ? 0 : -1} onClick={() => onChange(o.id)}
            onKeyDown={(e) => { const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]; if (by) { e.preventDefault(); move(by); } }}
            className={cx("relative flex items-start rounded-card border text-left", low ? "gap-2.5 p-2.5" : "gap-3 p-3.5", "transition-[border-color,background-color,box-shadow] duration-150", on ? "border-leaf bg-lime-soft/40 shadow-[0_0_0_1px_var(--leaf)]" : "border-line-2 bg-surface hover:border-line-3 hover:bg-surface-2")}>
            <span className={cx("grid shrink-0 place-items-center rounded-control", low ? "size-7" : "size-8", on ? "bg-leaf text-surface" : "bg-hover text-fg-2")}><Icon name={o.icon} size={low ? 13 : 15} /></span>
            <span className="min-w-0 flex-1 pr-5"><span className="block font-medium text-fg">{o.title}</span><span className={cx("block text-meta text-fg-2", !low && "mt-0.5")}>{o.note}</span></span>
            <span className={cx("absolute right-3 top-3 grid size-4 place-items-center rounded-full border", on ? "border-leaf bg-leaf" : "border-line-3 bg-surface")}>{on && <span className="size-1.5 rounded-full bg-white" />}</span>
          </button>
        );
      })}
    </div>
  );
}
/** Where a key moves the pick among `n` choices from `at`: arrows wrap around, Home and End go to the ends, any other key is null. */
export function segmentTo(key: string, at: number, n: number): number | null {
  if (key === "Home") return 0;
  if (key === "End") return n - 1;
  const by = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[key];
  return by ? (at + by + n) % n : null;
}
/** Two to four views of the same thing, such as pasted text or HTML. The thumb slides to the one picked; arrow keys, Home and End move it. */
export function Segmented<T extends string>({ label, value, options, onChange, disabled }: { label: string; value: T; options: { id: T; title: string; /** Drawn instead of the title, where there is little room. The title is still read out and shown on hover. */ icon?: IconName }[]; onChange: (v: T) => void; disabled?: boolean }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]), at = Math.max(0, options.findIndex((o) => o.id === value));
  const move = (n: number) => { onChange(options[n]!.id); refs.current[n]?.focus(); };
  // The thumb goes where the picked one really is: in a narrow place a long label takes more room than a short one. Until that is measured, all count as equally wide.
  const box = useRef<HTMLDivElement>(null), [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const measure = () => { const b = refs.current[at]; if (b?.offsetWidth) setThumb((t) => (t?.left === b.offsetLeft && t.width === b.offsetWidth ? t : { left: b.offsetLeft, width: b.offsetWidth })); };
    measure();
    const seen = new ResizeObserver(measure);
    for (const e of [box.current, ...refs.current.slice(0, options.length)]) if (e) seen.observe(e);
    return () => seen.disconnect();
  }, [at, options.length]);
  return (
    <div ref={box} role="radiogroup" aria-label={label} aria-disabled={disabled || undefined} className={cx("relative grid w-fit rounded-control bg-surface-2 p-0.5", disabled && "opacity-50")} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(min-content, 1fr))` }}>
      <span aria-hidden className="absolute inset-y-0.5 left-0 rounded-chip bg-surface shadow-sm transition-[transform,width] duration-200 ease-in-out" style={thumb ? { width: thumb.width, transform: `translateX(${thumb.left}px)` } : { width: `calc((100% - 4px) / ${options.length})`, transform: `translateX(calc(${at * 100}% + 2px))` }} />
      {options.map((o, n) => (
        <button key={o.id} ref={(e) => { refs.current[n] = e; }} type="button" role="radio" disabled={disabled} aria-label={o.icon && o.title} title={o.icon && o.title} aria-checked={n === at} tabIndex={n === at ? 0 : -1} onClick={() => onChange(o.id)}
          onKeyDown={(e) => { const to = segmentTo(e.key, at, options.length); if (to !== null) { e.preventDefault(); move(to); } }}
          className={cx("relative h-7 whitespace-nowrap rounded-chip px-3 text-ui", n === at ? "font-medium text-fg" : "text-fg-2 hover:text-fg")}>{o.icon ? <Icon name={o.icon} size={14} className="mx-auto" /> : o.title}</button>
      ))}
    </div>
  );
}
export function Meter({ value, total = 100, className, label }: { value: number; total?: number; className?: string; label?: string }) {
  const share = total > 0 ? Math.min(1, Math.max(0, value / total)) * 100 : 0;
  return <div role={label ? "meter" : undefined} aria-label={label} aria-valuenow={label ? Math.round(share) : undefined} aria-hidden={label ? undefined : true} className={cx("h-1.5 overflow-hidden rounded-full bg-press", className)}><div className="h-full rounded-full bg-leaf transition-[width] duration-500" style={{ width: `${share}%` }} /></div>;
}
/** What is read out of a wait whose share is known: that it began, that half is done, and that it is over. At every percent nobody could listen to anything else. */
export const saidOf = (text: string, value: number): string => (value >= 100 ? `${text}, done` : value >= 50 ? `${text}, half done` : text);
/** Such a wait, from 0 to 100. Whoever looks sees every percent. `says` is what stays the same while it goes on, when the line itself changes. */
export function Share({ value, text, says = text, label = says, children }: { value: number; text: string; says?: string; label?: string; /** Beside the line, such as a button to stop it. */ children?: ReactNode }) {
  return <div className="flex flex-col gap-1.5"><Meter value={value} label={label} /><div className="flex min-h-5 items-center justify-between gap-3"><p className="text-meta text-fg-2 tabular-nums">{text}, {value}%</p>{children}</div><p role="status" className="sr-only">{saidOf(says, value)}</p></div>;
}
/** For any wait over half a second: a moving bar and what is happening. */
export function Waiting({ text, className, now }: { text: string; className?: string; now?: boolean }) {
  return <div role="status" className={cx(!now && "wait", "flex flex-col gap-1.5", className)}><div className="h-1.5 overflow-hidden rounded-full bg-press"><div className="slide h-full w-[35%] rounded-full bg-leaf" /></div><p className="text-meta text-fg-2">{text}</p></div>;
}
export function Notice({ text, children, tone = "red" }: { text: string; children?: ReactNode; tone?: "red" | "amber" | "sage" }) {
  return (
    <div role={tone === "red" ? "alert" : "status"} className={cx("flex items-start gap-2 rounded-control px-3 py-2.5 text-ui", { red: "bg-red-soft text-red", amber: "bg-amber-soft text-amber", sage: "bg-lime-soft text-sage" }[tone])}>
      <Icon name={tone === "sage" ? "circle-check" : "triangle-exclamation"} size={14} className="mt-0.5" /><div className="min-w-0 flex-1 break-words">{text}</div>{children}
    </div>
  );
}
/** With fill, it stands in for a whole page and sits in the middle of the panel. */
export function Empty({ icon, title, text, children, fill }: { icon: IconName; title: string; text?: string; children?: ReactNode; fill?: boolean }) {
  const body = <div className="mx-auto flex w-full max-w-[420px] flex-col items-center gap-1.5 px-6 py-16 text-center"><span className="mb-2.5 grid size-12 place-items-center rounded-panel border border-line-2 bg-surface text-fg-2 shadow-xs"><Icon name={icon} size={20} /></span>{/* Filling the page, it is the page, so its title is the page's heading. */}{fill ? <h1 className="text-title">{title}</h1> : <h2 className="text-title">{title}</h2>}{text && <p className="text-pretty text-fg-2">{text}</p>}{children && <div className="mt-3 flex flex-wrap justify-center gap-2">{children}</div>}</div>;
  return fill ? <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto">{body}</div> : body;
}
export function Tag({ text, icon, tone = "gray" }: { text: string; icon?: IconName; tone?: "gray" | "red" | "amber" | "green" }) {
  return <span className={cx("inline-flex h-5.5 items-center gap-1.5 whitespace-nowrap rounded-chip px-2 text-meta font-medium", { gray: "bg-hover text-fg-2", red: "bg-red-soft text-red", amber: "bg-amber-soft text-amber", green: "bg-lime-soft text-sage" }[tone])}>{icon && <Icon name={icon} size={11} />}{text}</span>;
}
export function Grade({ letter, size = 24 }: { letter: string; size?: number }) {
  const tone = { A: "bg-lime-soft text-sage", B: "bg-lime-soft text-sage", C: "bg-amber-soft text-amber", D: "bg-amber-soft text-amber", F: "bg-red-soft text-red" }[letter] ?? "bg-hover text-fg-3";
  return <span className={cx("inline-grid shrink-0 place-items-center font-semibold", tone)} style={{ width: size, height: size, fontSize: size * 0.45, borderRadius: Math.min(12, size * 0.25) }}>{letter}</span>;
}

// Layout

/** The page's title and actions, centred over a column as wide as the page's Scroll (pass the same width). */
/** A small link above a page's title back to the project (website) the page belongs to. It also keeps that project lit in the sidebar. */
function ProjectBack({ host }: { host: string }) {
  useBelongsTo(host);
  const name = useCalled()(host);
  return <Link href={projectHref(host)} className="-ml-1.5 mb-1 inline-flex h-6 max-w-full items-center gap-1 rounded-control px-1.5 text-meta text-fg-2 hover:bg-hover hover:text-fg"><Icon name="chevron-left" size={10} /><span className="truncate">{name}</span></Link>;
}
/** The one width of every page, so a title, its tabs and what follows start at the same edge wherever someone goes. */
export const FRAME = "max-w-[1120px]";
/** The same column where the side padding is on the column itself. */
export const PADDED_FRAME = "px-gutter max-w-[calc(1120px+2*var(--page-gutter))]";
export function PageHeader({ title, subtitle, children, tabs, width = FRAME, project }: { title: string; subtitle?: ReactNode; children?: ReactNode; tabs?: ReactNode; width?: string; project?: string }) {
  return (
    <header className="shrink-0 border-b border-line-2 px-gutter pt-5">
      <div className={cx("mx-auto w-full", width)}>
        <div className={cx("flex flex-wrap items-center gap-x-4 gap-y-3", tabs ? "pb-3" : "pb-4")}>
          <div className="min-w-0 flex-1 basis-60">{project && <ProjectBack host={project} />}<h1 className="truncate text-page-title">{title}</h1>{subtitle && <p className="truncate text-fg-2">{subtitle}</p>}</div>
          {/* On a narrow page the actions stay in one row that slides, so the page itself starts sooner. The main one comes first there, or the edge of the screen would cut it. */}
          {children && <div className="flex flex-wrap items-center gap-2 @max-[768px]/page:-mx-gutter @max-[768px]/page:w-[calc(100%+2*var(--page-gutter))] @max-[768px]/page:flex-nowrap @max-[768px]/page:overflow-x-auto @max-[768px]/page:px-gutter @max-[768px]/page:py-0.5 @max-[768px]/page:[scrollbar-width:none] @max-[768px]/page:*:shrink-0 @max-[768px]/page:[&>[data-main]]:order-first">{children}</div>}
        </div>
        {tabs}
      </div>
    </header>
  );
}
/** Keeps the chosen tab in sight in a row of tabs that is wider than the screen. The row needs `aria-current` on that tab. */
export function useTabInView(...changes: unknown[]) {
  const row = useRef<HTMLElement>(null);
  useEffect(() => { const el = row.current, tab = el?.querySelector<HTMLElement>("[aria-current=page]"); if (el && tab) el.scrollLeft += tab.getBoundingClientRect().left - el.getBoundingClientRect().left - (el.clientWidth - tab.offsetWidth) / 2; }, changes);
  return row;
}
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; title: string; /** How many it holds. */ count?: number }[]; value: T; onChange: (t: T) => void }) {
  const row = useTabInView(value);
  return (
    <nav ref={row} className="-mb-px flex gap-5 overflow-x-auto [scrollbar-width:none]">
      {tabs.map((t) => <button key={t.id} type="button" aria-current={t.id === value ? "page" : undefined} onClick={() => onChange(t.id)} className={cx("h-9 whitespace-nowrap border-b-2 text-ui outline-offset-[-2px]", t.id === value ? "border-fg font-medium text-fg" : "border-transparent text-fg-2 hover:text-fg")}>{t.title}{t.count !== undefined && <span className="font-normal tabular-nums text-fg-2"> {t.count}</span>}</button>)}
    </nav>
  );
}
/** A centred column that lines up with the page title. With center, an empty state sits in the middle of the panel instead. */
export function Scroll({ children, width = FRAME, narrow, center, reach }: { children: ReactNode; width?: string; /** For forms and settings: the same edge as every page, in lines short enough to read. */ narrow?: boolean; center?: boolean; /** Nothing in it takes the keyboard, so it has to itself. */ reach?: boolean }) {
  return <div tabIndex={reach ? 0 : undefined} className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto outline-offset-[-2px]"><div className={center ? "grid min-h-full place-items-center p-gutter" : "px-gutter pb-28 pt-6"}>{center ? children : <div className={cx("mx-auto w-full", width)}>{narrow ? <div className="max-w-[768px]">{children}</div> : children}</div>}</div></div>;
}
/** A section on a very light ground of its own, so it is told from the next at a glance. */
export const PANEL = "rounded-card bg-surface-2 p-5 @max-[640px]/page:p-4";
export function Card({ title, note, children, action }: { title?: string; note?: ReactNode; children: ReactNode; action?: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={title ? id : undefined} className="flex flex-col gap-2">
      {(title || action) && <div className="flex min-h-5 items-center justify-between gap-3">{title && <h2 id={id} className="text-section-title">{title}</h2>}{action}</div>}
      <div className="divide-y divide-line rounded-card border border-line-2 bg-surface">{children}</div>
      {note && <div className="text-meta text-fg-2">{note}</div>}
    </section>
  );
}
export function Row({ title, note, end, children }: { title: ReactNode; note?: ReactNode; /** Keeps the controls on the right when they go below, under the headings of their columns. */ end?: boolean; children?: ReactNode }) {
  return <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5"><div className="min-w-0 flex-1 basis-40"><div className="break-words">{title}</div>{note && <div className="break-words text-meta text-fg-2">{note}</div>}</div>{children && <div className={cx("flex max-w-full flex-wrap items-center gap-2", end && "ml-auto")}>{children}</div>}</div>;
}
export const Pad = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cx("p-4", className)}>{children}</div>;

// Dialogs

const scrim = "fixed inset-0 z-40 bg-scrim transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0";
const sheet = "pop fixed left-1/2 top-1/2 z-40 flex max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-panel bg-surface shadow-lg outline-none";
export function Sheet({ title, open, onClose, width = "max-w-[500px]", footer, children, onSubmit }: { title: string; open: boolean; onClose: () => void; width?: string; footer: ReactNode; children: ReactNode; onSubmit?: () => void }) {
  // Noted while drawing, before a field inside takes the focus: closing gives it back to whatever opened this.
  const opener = useRef<Element | null>(null), was = useRef(false);
  if (open && !was.current && typeof document !== "undefined") opener.current = document.activeElement;
  was.current = open;
  const back = () => (opener.current instanceof HTMLElement && opener.current.isConnected && opener.current !== document.body ? opener.current : true);
  return (
    <Dialog.Root open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <Dialog.Portal><Dialog.Backdrop className={scrim} /><Dialog.Popup finalFocus={back} className={cx(sheet, width)} render={<form onSubmit={(e) => { e.preventDefault(); onSubmit?.(); }} />}>
        <Dialog.Title className="flex h-13 shrink-0 items-center border-b border-line-2 px-gutter text-title">{title}</Dialog.Title>
        <div className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto p-gutter">{children}</div>
        <div className="flex h-15 shrink-0 items-center justify-end gap-2 border-t border-line-2 px-gutter">{footer}</div>
      </Dialog.Popup></Dialog.Portal>
    </Dialog.Root>
  );
}
export function Confirm({ open, title, text, actions, cancel = "Cancel", busy, error, onClose }: { open: boolean; title: string; text: string; actions: { title: string; danger?: boolean; /** The question stays open until the caller closes it, to show `busy` and `error`. */ stays?: boolean; onClick: () => void }[]; cancel?: string; /** What is happening, while it can't be closed. */ busy?: string | false; error?: string | null; onClose: () => void }) {
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <AlertDialog.Portal><AlertDialog.Backdrop className={scrim} /><AlertDialog.Popup className={cx(sheet, "max-w-[420px] gap-1.5 p-5")}>
        <AlertDialog.Title className="text-title">{title}</AlertDialog.Title><AlertDialog.Description className="text-fg-2">{text}</AlertDialog.Description>
        {error && <div className="mt-2"><Notice text={error} /></div>}{busy && <div className="mt-2"><Waiting text={busy} /></div>}
        <div className="mt-4 flex flex-wrap justify-end gap-2"><AlertDialog.Close render={<Button disabled={Boolean(busy)} />}>{cancel}</AlertDialog.Close>{actions.map((a) => <Button key={a.title} disabled={Boolean(busy)} kind={a.danger ? "destructive" : "primary"} onClick={() => { if (!a.stays) onClose(); a.onClick(); }}>{a.title}</Button>)}</div>
      </AlertDialog.Popup></AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
export function Copy({ text, label = "Copy", kind }: { text: string; label?: string; kind?: Kind }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1600); return () => clearTimeout(t); }, [done]);
  return <Button kind={kind} icon={done ? "check" : "copy"} onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true))}>{done ? "Copied" : label}</Button>;
}
