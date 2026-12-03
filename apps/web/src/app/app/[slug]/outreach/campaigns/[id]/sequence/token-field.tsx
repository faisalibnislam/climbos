"use client";

// A subject or message field that shows merge fields and word choices as chips (December audit #35).
// The value in and out is the stored text, syntax and all; only the screen reads "First name, or “there”".
// Typing or pasting the syntax by hand turns it into a chip too, and copying a chip copies its syntax.

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { OUTREACH_VARIABLES } from "@climbos/leads/outreach";
import { Select } from "@/components/ui/select";
import { buttonClass, inputClass, layerClass, popupClass, textareaClass, triggerCollision } from "@/components/ui/styles";
import { VARIABLE_LABEL, mergeRaw, spinRaw, splitTokens, tokenLabel, type Segment } from "./merge-tokens";

export type TokenFieldHandle = { insert: (raw: string) => void; focus: () => void };

const CHIP = "mx-px inline rounded-chip bg-blue-soft px-1.5 py-px text-blue cursor-pointer whitespace-nowrap hover:bg-blue-soft/70";

function chipNode(seg: Segment): HTMLSpanElement {
  const s = document.createElement("span");
  s.setAttribute("contenteditable", "false");
  s.dataset.raw = seg.raw;
  s.dataset.kind = seg.kind;
  s.className = CHIP;
  s.textContent = tokenLabel(seg);
  return s;
}

/** Draws the value flat: text nodes and chips, plus a closing line break so a last empty line shows. */
export function renderInto(el: HTMLElement, value: string, multiline: boolean) {
  const nodes: Node[] = splitTokens(value).map((seg) => (seg.kind === "text" ? document.createTextNode(seg.raw) : chipNode(seg)));
  if (multiline && value.endsWith("\n")) {
    const br = document.createElement("br");
    br.dataset.tail = "";
    nodes.push(br);
  }
  el.replaceChildren(...nodes);
}

/** The stored text for what's on screen (or for a copied piece of it). */
export function serialize(root: Node): string {
  let out = "";
  const walk = (n: Node) => {
    n.childNodes.forEach((c) => {
      if (c.nodeType === Node.TEXT_NODE) out += (c.textContent ?? "").replace(/​/g, "");
      else if (c instanceof HTMLElement) {
        if (c.dataset.raw !== undefined) out += c.dataset.raw;
        else if (c.tagName === "BR") {
          if (c.dataset.tail === undefined) out += "\n";
        } else if (c.tagName === "DIV" || c.tagName === "P") {
          if (out && !out.endsWith("\n")) out += "\n";
          walk(c);
        } else walk(c);
      }
    });
  };
  walk(root);
  return out;
}

/** Whether the screen strayed from the flat drawing (browser line breaks, styled spans, syntax typed by hand). */
function needsRedraw(el: HTMLElement, value: string): boolean {
  let chips = 0;
  const kids = [...el.childNodes];
  for (const [i, c] of kids.entries()) {
    if (c.nodeType === Node.TEXT_NODE) continue;
    if (c instanceof HTMLElement && c.dataset.raw !== undefined) chips++;
    else if (c instanceof HTMLElement && c.tagName === "BR" && c.dataset.tail !== undefined && i === kids.length - 1) continue;
    else return true;
  }
  return chips !== splitTokens(value).filter((s) => s.kind !== "text").length || (value.endsWith("\n") !== (kids.at(-1) instanceof HTMLBRElement));
}

/** Where a point on screen falls in the stored text. */
function rawOffsetAt(root: HTMLElement, node: Node, offset: number): number {
  const r = document.createRange();
  r.setStart(root, 0);
  r.setEnd(node, offset);
  const box = document.createElement("div");
  box.append(r.cloneContents());
  return serialize(box).length;
}

function caretOffset(root: HTMLElement): number | null {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !root.contains(sel.anchorNode)) return null;
  const r = sel.getRangeAt(0);
  return rawOffsetAt(root, r.endContainer, r.endOffset);
}

/** Puts the caret at a place in the stored text (after a chip when the place falls inside one). */
function placeCaret(root: HTMLElement, target: number) {
  const r = document.createRange();
  let acc = 0;
  let done = false;
  for (const c of root.childNodes) {
    if (c.nodeType === Node.TEXT_NODE) {
      const len = c.textContent?.length ?? 0;
      if (target <= acc + len) {
        r.setStart(c, target - acc);
        done = true;
        break;
      }
      acc += len;
    } else if (c instanceof HTMLElement && c.dataset.raw !== undefined) {
      if (target <= acc) {
        r.setStartBefore(c);
        done = true;
        break;
      }
      acc += c.dataset.raw.length;
      if (target <= acc) {
        r.setStartAfter(c);
        done = true;
        break;
      }
    }
  }
  if (!done) {
    const tail = root.lastChild instanceof HTMLBRElement ? root.lastChild : null;
    if (tail) r.setStartBefore(tail);
    else r.setStart(root, root.childNodes.length);
  }
  r.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(r);
}

type Props = {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  onFocus?: () => void;
  multiline?: boolean;
  disabled?: boolean;
  placeholder?: string;
  maxLength?: number;
  labelledBy: string;
  describedBy?: string;
};

export const TokenField = forwardRef<TokenFieldHandle, Props>(function TokenField({ value, onChange, onBlur, onFocus, multiline = false, disabled, placeholder, maxLength, labelledBy, describedBy }, handle) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef<string | null>(null);
  const saved = useRef<Range | null>(null);
  const [chip, setChip] = useState<{ el: HTMLElement; seg: Segment; id: number } | null>(null);

  // Draw the value when it changes from outside (first render, another version, an undo of a save).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || shown.current === value) return;
    const caret = document.activeElement === el ? caretOffset(el) : null;
    renderInto(el, value, multiline);
    shown.current = value;
    if (caret !== null) placeCaret(el, Math.min(caret, value.length));
  }, [value, multiline]);

  // Keep the last caret, so Personalise inserts where the person was typing.
  useEffect(() => {
    const keep = () => {
      const el = ref.current;
      const sel = window.getSelection();
      if (el && sel?.rangeCount && el.contains(sel.anchorNode)) saved.current = sel.getRangeAt(0).cloneRange();
    };
    document.addEventListener("selectionchange", keep);
    return () => document.removeEventListener("selectionchange", keep);
  }, []);

  const emit = () => {
    const el = ref.current;
    if (!el) return;
    let next = serialize(el);
    if (!multiline) next = next.replace(/[\r\n]+/g, " ");
    if (maxLength !== undefined && next.length > maxLength && next.length > (shown.current?.length ?? 0)) {
      // Over the limit: put back what was there.
      const caret = caretOffset(el);
      renderInto(el, shown.current ?? "", multiline);
      placeCaret(el, Math.min(caret ?? 0, shown.current?.length ?? 0));
      return;
    }
    if (needsRedraw(el, next) || (!multiline && next !== serialize(el))) {
      const caret = caretOffset(el);
      renderInto(el, next, multiline);
      placeCaret(el, caret ?? next.length);
    }
    shown.current = next;
    onChange(next);
  };

  const insertText = (text: string) => {
    const el = ref.current;
    if (!el || disabled) return;
    const sel = window.getSelection();
    if (!sel) return;
    let r: Range;
    if (sel.rangeCount && el.contains(sel.anchorNode)) r = sel.getRangeAt(0);
    else if (saved.current && el.contains(saved.current.startContainer)) r = saved.current;
    else {
      r = document.createRange();
      const tail = el.lastChild instanceof HTMLBRElement ? el.lastChild : null;
      if (tail) r.setStartBefore(tail);
      else r.setStart(el, el.childNodes.length);
    }
    r.deleteContents();
    const node = document.createTextNode(text);
    r.insertNode(node);
    r.setStartAfter(node);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    emit();
  };

  useImperativeHandle(handle, () => ({
    insert: (raw: string) => {
      const el = ref.current;
      if (!el) return;
      // Focusing moves the caret to the start, so take the place first and put it back.
      const sel = window.getSelection();
      const here = sel?.rangeCount && el.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : saved.current;
      el.focus();
      if (sel && here && el.contains(here.startContainer)) {
        sel.removeAllRanges();
        sel.addRange(here);
      }
      insertText(raw);
    },
    focus: () => ref.current?.focus(),
  }));

  const changeChip = (raw: string | null) => {
    if (!chip) return;
    if (raw === null) {
      chip.el.remove();
      setChip(null);
    } else {
      const seg = splitTokens(raw)[0]!;
      chip.el.dataset.raw = raw;
      chip.el.textContent = tokenLabel(seg);
      setChip({ ...chip, seg });
    }
    emit();
  };

  const copy = (e: React.ClipboardEvent, cut: boolean) => {
    const sel = window.getSelection();
    if (!sel?.rangeCount) return;
    const box = document.createElement("div");
    box.append(sel.getRangeAt(0).cloneContents());
    e.preventDefault();
    e.clipboardData.setData("text/plain", serialize(box));
    if (cut && !disabled) {
      sel.getRangeAt(0).deleteContents();
      emit();
    }
  };

  return (
    <>
      <div
        ref={ref}
        role="textbox"
        aria-multiline={multiline || undefined}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-disabled={disabled || undefined}
        contentEditable={!disabled}
        suppressContentEditableWarning
        spellCheck
        data-placeholder={placeholder}
        className={[
          multiline ? `${textareaClass} min-h-48 whitespace-pre-wrap` : `${inputClass} flex items-center overflow-x-auto whitespace-pre leading-7 [scrollbar-width:none]`,
          "break-words cursor-text empty:before:pointer-events-none empty:before:text-fg-3 empty:before:content-[attr(data-placeholder)]",
          disabled ? "cursor-not-allowed opacity-55" : "",
        ].join(" ")}
        onInput={emit}
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (multiline) insertText("\n");
          } else if ((e.metaKey || e.ctrlKey) && ["b", "i", "u"].includes(e.key.toLowerCase())) e.preventDefault();
        }}
        onPaste={(e) => {
          e.preventDefault();
          const text = e.clipboardData.getData("text/plain");
          insertText(multiline ? text.replace(/\r\n?/g, "\n") : text.replace(/[\r\n]+/g, " "));
        }}
        onDrop={(e) => e.preventDefault()}
        onCopy={(e) => copy(e, false)}
        onCut={(e) => copy(e, true)}
        onClick={(e) => {
          const t = (e.target as HTMLElement).closest<HTMLElement>("[data-raw]");
          if (!t || disabled || !ref.current?.contains(t)) return;
          const seg = splitTokens(t.dataset.raw ?? "")[0];
          if (seg && seg.kind !== "text") setChip({ el: t, seg, id: Date.now() });
        }}
      />
      <Popover.Root open={chip !== null} onOpenChange={(o) => (o ? null : setChip(null))}>
        <Popover.Portal>
          <Popover.Positioner anchor={chip?.el ?? null} className={layerClass} collisionAvoidance={triggerCollision} side="bottom" align="start" sideOffset={6} collisionPadding={12}>
            <Popover.Popup className={`${popupClass} flex max-h-[var(--available-height)] w-[min(300px,calc(100vw-24px))] flex-col gap-3 overflow-y-auto p-3`}>
              {chip ? <ChipEditor key={chip.id} seg={chip.seg} onChange={changeChip} onDone={() => setChip(null)} /> : null}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </>
  );
});

/** Changes one chip: a merge field and its fallback, or the words that vary. */
function ChipEditor({ seg, onChange, onDone }: { seg: Segment; onChange: (raw: string | null) => void; onDone: () => void }) {
  // The fallback as typed (the stored one is trimmed), so a space between words isn't swallowed.
  const [fallback, setFallback] = useState(seg.kind === "merge" ? (seg.fallback ?? "") : "");
  if (seg.kind === "merge") {
    const names: string[] = [...OUTREACH_VARIABLES];
    if (!names.includes(seg.name)) names.push(seg.name);
    return (
      <>
        <div className="flex flex-col gap-0.5">
          <Popover.Title className="text-ui font-medium">Merge field</Popover.Title>
          <Popover.Description className="text-meta text-fg-2">Filled in from each person&apos;s details.</Popover.Description>
        </div>
        <Select aria-label="Field" value={seg.name} onValueChange={(v) => onChange(mergeRaw(v, fallback))} options={names.map((n) => ({ value: n, label: VARIABLE_LABEL[n] ?? n }))} />
        <label className="flex flex-col gap-1">
          <span className="text-meta text-fg-2">If someone doesn&apos;t have it, write</span>
          <input className={inputClass} value={fallback} placeholder="Leave empty to skip them" maxLength={60} onChange={(e) => {
              setFallback(e.target.value);
              onChange(mergeRaw(seg.name, e.target.value));
            }} />
        </label>
        <ChipFooter onRemove={() => onChange(null)} onDone={onDone} />
      </>
    );
  }
  if (seg.kind !== "spin") return null;
  const set = (i: number, v: string) => onChange(spinRaw(seg.options.map((o, j) => (j === i ? v : o))));
  return (
    <>
      <div className="flex flex-col gap-0.5">
        <Popover.Title className="text-ui font-medium">Words that vary</Popover.Title>
        <Popover.Description className="text-meta text-fg-2">Each person gets one of these.</Popover.Description>
      </div>
      <div className="flex flex-col gap-2">
        {seg.options.map((o, i) => (
          <div key={i} className="flex items-center gap-2">
            <input className={inputClass} aria-label={`Option ${i + 1}`} value={o} maxLength={120} onChange={(e) => set(i, e.target.value)} />
            {seg.options.length > 2 ? (
              <button type="button" className={buttonClass("ghost", "sm")} onClick={() => onChange(spinRaw(seg.options.filter((_, j) => j !== i)))}>
                Remove
              </button>
            ) : null}
          </div>
        ))}
        {seg.options.length < 6 ? (
          <button type="button" className={`${buttonClass("ghost", "sm")} self-start`} onClick={() => onChange(spinRaw([...seg.options, ""]))}>
            Add an option
          </button>
        ) : null}
      </div>
      <ChipFooter onRemove={() => onChange(null)} onDone={onDone} />
    </>
  );
}

function ChipFooter({ onRemove, onDone }: { onRemove: () => void; onDone: () => void }) {
  return (
    <div className="flex justify-between gap-2 border-t border-line pt-3">
      <button type="button" className={buttonClass("ghost", "sm")} onClick={onRemove}>
        Take it out
      </button>
      <button type="button" className={buttonClass("secondary", "sm")} onClick={onDone}>
        Done
      </button>
    </div>
  );
}
