"use client";

import { Popover } from "@base-ui/react/popover";
import { useState } from "react";
import { HiddenValue } from "./hidden-value";
import { controlHeight, layerClass, triggerCollision, popupClass, type ControlSize } from "./styles";
import { Tooltip } from "./tooltip";

/** A small palette that reads well on white and dark backgrounds. */
export const COLOR_SWATCHES = [
  "#2f3c29", "#4d6043", "#94c256", "#1f7a5a", "#2f6670", "#1d4ed8", "#4338ca", "#7c3aed",
  "#a12f4b", "#be123c", "#c2410c", "#b45309", "#725506", "#57534e", "#334155", "#111827",
];

const HEX = /^#[0-9a-fA-F]{6}$/;

/**
 * A colour field (replaces type="color", which opens the system colour
 * window). A swatch button opens a climbOS palette with a hex field.
 * Posts "#rrggbb" under `name` when given.
 */
export function ColorPicker({
  value: controlled,
  defaultValue = "#2f3c29",
  onValueChange,
  name,
  swatches = COLOR_SWATCHES,
  size = "md",
  className = "",
  "aria-label": ariaLabel = "Pick a colour",
}: {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  name?: string;
  swatches?: string[];
  size?: ControlSize;
  className?: string;
  "aria-label"?: string;
}) {
  const [inner, setInner] = useState(defaultValue);
  const current = controlled ?? inner;
  const [draft, setDraft] = useState(current);
  const set = (v: string) => {
    if (controlled === undefined) setInner(v);
    setDraft(v);
    onValueChange?.(v);
  };
  return (
    <div className={`relative shrink-0 ${className}`} data-ui-control="">
      <Popover.Root onOpenChange={(open) => open && setDraft(current)}>
        <Tooltip content={ariaLabel}>
          <Popover.Trigger
            aria-label={ariaLabel}
            data-ui-trigger=""
            className={`grid w-11 place-items-center rounded-control border border-line-2 bg-surface p-1 outline-none hover:border-line-3 focus-visible:border-sage focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-sage data-[popup-open]:border-sage ${controlHeight[size]}`}
          >
            <span className="size-full rounded-chip ring-1 ring-inset ring-black/10" style={{ background: HEX.test(current) ? current : "transparent" }} />
          </Popover.Trigger>
        </Tooltip>
        <Popover.Portal>
          <Popover.Positioner className={layerClass} collisionAvoidance={triggerCollision} sideOffset={4} align="start" collisionPadding={8}>
            <Popover.Popup className={`${popupClass} max-h-[var(--available-height)] w-56 overflow-y-auto p-3`} aria-label={ariaLabel}>
              <div className="grid grid-cols-8 gap-1.5" role="group" aria-label="Colours">
                {swatches.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={c}
                    aria-pressed={c.toLowerCase() === current.toLowerCase()}
                    onClick={() => set(c)}
                    className="aspect-square rounded-tiny ring-1 ring-inset ring-black/10 outline-none hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-solid focus-visible:outline-sage aria-pressed:ring-2 aria-pressed:ring-fg aria-pressed:ring-offset-1 aria-pressed:ring-offset-surface"
                    style={{ background: c }}
                  />
                ))}
              </div>
              <label className="mt-3 flex items-center gap-2 text-meta text-fg-2">
                Hex
                <input
                  value={draft}
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    setDraft(v);
                    if (HEX.test(v)) set(v);
                  }}
                  spellCheck={false}
                  className={`${controlHeight.sm} min-w-0 flex-1 rounded-control border border-line-2 bg-surface px-2 font-mono text-fg focus:border-sage focus:outline-none focus:ring-[3px] focus:ring-sage/20`}
                />
              </label>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <HiddenValue name={name} value={current} />
    </div>
  );
}
