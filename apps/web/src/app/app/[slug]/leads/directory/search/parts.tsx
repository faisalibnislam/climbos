"use client";

// Small pieces the Directory people search shares: the "after 0.5 s" progress
// bar every wait gets, the side sheet, count badges and removable chips.

import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useState, type ReactNode } from "react";
import { PendingProgress, ProgressBar } from "@/components/progress";
import { dialogBackdropClass } from "@/components/ui/confirm-dialog";
import { IconX } from "@/components/icons";
import { Tooltip } from "@/components/ui/tooltip";

/** True once `active` has stayed true for `ms`. */
export function useDelayed(active: boolean, ms = 500): boolean {
  const [late, setLate] = useState(false);
  if (!active && late) setLate(false);
  useEffect(() => {
    if (!active) return;
    const t = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(t);
  }, [active, ms]);
  return active && late;
}

/**
 * The owner's rule: any wait over 0.5 s shows a progress bar that says what's
 * happening and what's slow. With `percent` (real progress) the bar shows it;
 * otherwise it eases forward through `stages` over `expectedMs`.
 */
export function WaitProgress({
  pending,
  stages,
  expectedMs = 2_000,
  title,
  percent,
  detail,
  className = "",
}: {
  pending: boolean;
  stages: readonly string[];
  expectedMs?: number;
  title: string;
  percent?: number;
  detail?: string;
  className?: string;
}) {
  const late = useDelayed(pending);
  if (!late) return null;
  return (
    <div className={className} data-testid="wait-progress">
      {typeof percent === "number" ? (
        <div className="flex flex-col gap-1.5">
          <ProgressBar percent={percent} label={title} />
          <p aria-live="polite" className="truncate text-meta text-fg-2">
            {stages[0] ?? title}
            {detail ? <span> · {detail}</span> : null}
          </p>
        </div>
      ) : (
        <PendingProgress pending={pending} stages={stages} expectedMs={expectedMs} title={title} />
      )}
    </div>
  );
}

/**
 * The counts filling in after the people are shown: one line in the results header (so nothing below moves), the
 * text at once and the bar once it's been half a second.
 */
export function CountsProgress({ pending, what }: { pending: boolean; what: string }) {
  const late = useDelayed(pending);
  if (!pending) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-2" data-testid="counts-progress">
      {late ? (
        <span className="w-14 shrink-0">
          <ProgressBar label={what} />
        </span>
      ) : null}
      <span aria-live="polite" className="truncate">
        {what}
      </span>
    </span>
  );
}

/** A count badge (pills are fine for counts). */
export function CountBadge({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <span aria-label={label} className="tnum inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-lime px-1 text-caption text-lime-ink">
      {children}
    </span>
  );
}

/** A picked value with a remove button. Exclusions read "Not …" on a red wash. */
export function ValueChip({ children, onRemove, removeLabel, tone = "include" }: { children: ReactNode; onRemove: () => void; removeLabel: string; tone?: "include" | "exclude" }) {
  return (
    <span
      className={`inline-flex h-6 max-w-full items-center gap-1 rounded-chip border pl-2 pr-0.5 text-meta ${tone === "exclude" ? "border-transparent bg-red-soft text-red" : "border-line-2 bg-surface text-fg"}`}
    >
      <span className="min-w-0 truncate">
        {tone === "exclude" ? <span className="font-medium">Not </span> : null}
        {children}
      </span>
      <Tooltip content={removeLabel}>
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeLabel}
          className="grid size-5 shrink-0 place-items-center rounded-tiny text-current opacity-70 outline-none hover:bg-hover hover:opacity-100 focus-visible:ring-2 focus-visible:ring-sage"
        >
          <IconX className="size-3" />
        </button>
      </Tooltip>
    </span>
  );
}

const sheetSide = {
  right: "right-0 rounded-l-panel border-l data-[starting-style]:translate-x-full data-[ending-style]:translate-x-full",
  left: "left-0 rounded-r-panel border-r data-[starting-style]:-translate-x-full data-[ending-style]:-translate-x-full",
};

/** A side sheet (480px from the right, or the filters from the left on narrow screens). */
export function Sheet({
  open,
  onOpenChange,
  side = "right",
  title,
  description,
  children,
  footer,
  width = "w-[min(480px,100vw)]",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side?: "left" | "right";
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup
          className={`fixed inset-y-0 z-[70] flex ${width} flex-col border-line bg-surface text-fg shadow-lg outline-none transition-transform duration-(--dur-sheet) ease-drawer data-[ending-style]:duration-(--dur-sheet-out) ${sheetSide[side]}`}
        >
          <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
            <div className="flex min-w-0 flex-col gap-0.5">
              <Dialog.Title className="truncate text-title">{title}</Dialog.Title>
              {description ? <Dialog.Description className="text-ui text-fg-2">{description}</Dialog.Description> : null}
            </div>
            <Tooltip content="Close">
              <Dialog.Close aria-label="Close" className="grid size-8 shrink-0 place-items-center rounded-control text-fg-2 hover:bg-hover hover:text-fg">
                <IconX className="size-4" />
              </Dialog.Close>
            </Tooltip>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer ? <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div> : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
