"use client";

// The search box that reads plain language (docs/intelligence-reference.md
// "Search"): what you type, then "Read as" with one filter tag per chip
// (each opens a small editor: tick values off, change a range, remove it),
// the words left for the keyword search, and "Did you mean…" with one-click
// answers, best guess first. A wait over half a second shows a progress bar
// that says what is being read (the owner's rule).

import { Popover } from "@base-ui/react/popover";
import { useEffect, useId, useState, type ReactNode } from "react";
import { chipText, FIELD_LABEL, type Ambiguity, type Chip, type Choice } from "@climbos/leads/search";
import { IconSearch, IconX } from "@/components/icons";
import { Checkbox } from "@/components/ui/choices";
import { NumberInput } from "@/components/ui/number-input";
import { Spinner } from "@/components/ui/spinner";
import { buttonClass, inputClass, layerClass, triggerCollision, popupClass } from "@/components/ui/styles";
import { PendingProgress } from "@/components/progress";
import { Tooltip } from "@/components/ui/tooltip";

export type SmartSearchBoxProps = {
  value: string;
  onChange: (text: string) => void;
  /** Enter: search now. */
  onSubmit?: () => void;
  placeholder: string;
  label: string;
  /** The chips in force (what the results are filtered by). */
  chips: Chip[];
  /** Words the keyword search is using. */
  keywords: string;
  /** Questions still open. */
  ambiguities: Ambiguity[];
  notes?: string[];
  /** The engine is reading (meaning, the model). */
  pending?: boolean;
  onRemoveChip: (chip: Chip) => void;
  onEditChip: (chip: Chip, next: Chip) => void;
  onChoose: (question: Ambiguity, choice: Choice) => void;
  /** Extra controls on the right of the box (saved searches, the filters button). */
  children?: ReactNode;
};

const READING_STAGES = ["Reading your search", "Matching job titles and industries by meaning", "Asking the local model about the words left over"] as const;

export function SmartSearchBox({ value, onChange, onSubmit, placeholder, label, chips, keywords, ambiguities, notes = [], pending = false, onRemoveChip, onEditChip, onChoose, children }: SmartSearchBoxProps) {
  const readId = useId();
  const late = useLate(pending);
  const showRow = chips.length > 0 || (keywords.trim() && keywords.trim() !== value.trim());
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <form
          role="search"
          className="relative min-w-0 flex-1 basis-64"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit?.();
          }}
        >
          <IconSearch aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3" />
          <input
            aria-label={label}
            aria-describedby={showRow ? readId : undefined}
            placeholder={placeholder}
            value={value}
            maxLength={300}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => onChange(e.target.value)}
            className={`${inputClass} pl-8 pr-8`}
          />
          {pending ? (
            <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-fg-3">
              <Spinner />
              <span className="sr-only">Reading your search</span>
            </span>
          ) : null}
        </form>
        {children}
      </div>

      {showRow ? (
        <div id={readId} className="flex flex-wrap items-center gap-1.5" aria-label="How climbOS read your search" role="group">
          <span className="text-meta text-fg-2">Read as</span>
          {chips.map((c) => (
            <ChipTag key={c.id} chip={c} onRemove={() => onRemoveChip(c)} onEdit={(next) => onEditChip(c, next)} />
          ))}
          {keywords.trim() ? (
            <span className="inline-flex h-6 max-w-full items-center rounded-chip border border-line-2 bg-surface-2 px-2 text-meta text-fg-2">
              <span className="min-w-0 truncate">Keywords: &ldquo;{keywords.trim()}&rdquo;</span>
            </span>
          ) : null}
        </div>
      ) : null}

      {ambiguities.map((a) => (
        <div key={a.id} className="flex flex-wrap items-center gap-1.5" role="group" aria-label={a.question}>
          <span className="text-meta text-fg-2">{a.question}</span>
          {a.choices.map((ch, i) => (
            <button key={ch.id} type="button" onClick={() => onChoose(a, ch)} className={buttonClass(i === 0 ? "secondary" : "ghost", "sm", "h-7 rounded-chip")}>
              {ch.label}
            </button>
          ))}
        </div>
      ))}

      {notes.length ? <p className="truncate text-meta text-fg-2">{notes[0]}</p> : null}

      {late ? <PendingProgress pending={pending} stages={READING_STAGES} expectedMs={900} title="Reading your search" /> : null}
    </div>
  );
}

/** True once `active` has stayed true for half a second. */
function useLate(active: boolean, ms = 500): boolean {
  const [late, setLate] = useState(false);
  if (!active && late) setLate(false);
  useEffect(() => {
    if (!active) return;
    const t = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(t);
  }, [active, ms]);
  return active && late;
}

/** One chip: a filter tag; clicking it opens its editor. */
function ChipTag({ chip, onRemove, onEdit }: { chip: Chip; onRemove: () => void; onEdit: (next: Chip) => void }) {
  const [open, setOpen] = useState(false);
  const text = chipText(chip, FIELD_LABEL[chip.field]);
  const tone = chip.field === "technology_not" || chip.field === "industry_not" || chip.field === "company_not" ? "border-transparent bg-red-soft text-red" : chip.source === "rule" ? "border-line-2 bg-surface text-fg" : "border-sage/40 bg-lime-soft text-fg";
  return (
    <span className={`inline-flex h-6 max-w-full items-center gap-0.5 rounded-chip border pl-0.5 pr-0.5 text-meta ${tone}`} data-chip={chip.field}>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger className="h-5 min-w-0 truncate rounded-tiny px-1.5 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-sage" aria-label={`Edit ${text}`}>
          {text}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner className={layerClass} collisionAvoidance={triggerCollision} side="bottom" align="start" sideOffset={6} collisionPadding={12}>
            <Popover.Popup className={`${popupClass} max-h-[min(var(--available-height),60vh)] w-[min(320px,calc(100vw-24px))] overflow-y-auto p-3`}>
              <Popover.Title className="text-ui font-medium">{FIELD_LABEL[chip.field]}</Popover.Title>
              <ChipEditor
                chip={chip}
                onDone={(next) => {
                  setOpen(false);
                  if (next) onEdit(next);
                  else onRemove();
                }}
              />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <Tooltip content={`Remove ${text}`}>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${text}`}
          className="grid size-5 shrink-0 place-items-center rounded-tiny text-current opacity-70 outline-none hover:bg-hover hover:opacity-100 focus-visible:ring-2 focus-visible:ring-sage"
        >
          <IconX className="size-3" />
        </button>
      </Tooltip>
    </span>
  );
}

/** Tick values off (a title expansion's titles, several countries), or change a range. */
function ChipEditor({ chip, onDone }: { chip: Chip; onDone: (next: Chip | null) => void }) {
  const many = chip.values.length > 1;
  const [kept, setKept] = useState<string[]>(chip.values);
  const [min, setMin] = useState<number | null>(chip.range?.min ?? null);
  const [max, setMax] = useState<number | null>(chip.range?.max ?? null);
  const labelOf = (v: string, i: number) => (chip.labels.length === chip.values.length ? chip.labels[i]! : v);
  const apply = () => {
    if (chip.range) {
      if (min === null && max === null) return onDone(null);
      const range = { ...(min !== null ? { min } : {}), ...(max !== null ? { max } : {}) };
      return onDone({ ...chip, range, labels: [min !== null && max !== null ? `${min}–${max}` : min !== null ? `${min}+` : `Up to ${max}`] });
    }
    if (!kept.length) return onDone(null);
    const labels = chip.field === "title_like" ? kept.slice(0, 8) : chip.values.map(labelOf).filter((_, i) => kept.includes(chip.values[i]!));
    return onDone({ ...chip, id: `${chip.id}~${kept.length}`, values: kept, labels });
  };
  return (
    <div className="mt-2 flex flex-col gap-3">
      {chip.summary ? <p className="text-meta text-fg-2">Titles nearest to &ldquo;{chip.summary}&rdquo; by meaning. Untick any that don&apos;t belong.</p> : null}
      {chip.range ? (
        <div className="grid grid-cols-2 gap-2">
          <NumberInput aria-label="At least" placeholder="At least" value={min} onValueChange={setMin} min={0} />
          <NumberInput aria-label="At most" placeholder="At most" value={max} onValueChange={setMax} min={0} />
        </div>
      ) : many ? (
        <ul className="flex flex-col gap-1.5" aria-label="Values">
          {chip.values.map((v, i) => (
            <li key={v}>
              <Checkbox label={labelOf(v, i)} checked={kept.includes(v)} onCheckedChange={(on) => setKept((k) => (on ? [...k, v] : k.filter((x) => x !== v)))} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-ui">{chip.labels.join(", ")}</p>
      )}
      <div className="flex justify-end gap-2 border-t border-line pt-3">
        <button type="button" className={buttonClass("ghost", "sm")} onClick={() => onDone(null)}>
          Remove
        </button>
        {chip.range || many ? (
          <button type="button" className={buttonClass("secondary", "sm")} onClick={apply}>
            Apply
          </button>
        ) : null}
      </div>
    </div>
  );
}
