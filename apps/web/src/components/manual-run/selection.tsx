"use client";

// Ticked rows for lists that have no bulk bar of their own (Leads › People,
// Opportunities), and the bar that runs Enrich and Check buying intent on
// them: the ticked rows, or "all matching" the page's filters.

import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { Button, Checkbox, MenuItem } from "@/components/ui";
import type { ManualKind, ManualTarget } from "@/lib/manual-run";
import { ManualRunButtons } from "./manual-run-buttons";

type Store = { rows: Map<string, string>; picked: Map<string, string>; all: boolean; version: number; listeners: Set<() => void> };
const stores = new Map<string, Store>();
const storeOf = (scope: string) => {
  let s = stores.get(scope);
  if (!s) stores.set(scope, (s = { rows: new Map(), picked: new Map(), all: false, version: 0, listeners: new Set() }));
  return s;
};
const emit = (s: Store) => {
  s.version++;
  for (const l of s.listeners) l();
};
function useStore(scope: string): Store {
  const s = storeOf(scope);
  useSyncExternalStore(
    (l) => {
      s.listeners.add(l);
      return () => void s.listeners.delete(l);
    },
    () => s.version,
    () => 0,
  );
  return s;
}

/**
 * One row's tick box. `value` is what a run takes for the row (a company id; for
 * an opportunity, its company), `id` keeps rows apart.
 */
export function SelectRow({ scope, id, value, label }: { scope: string; id: string; value: string; label: string }) {
  const s = useStore(scope);
  useEffect(() => {
    s.rows.set(id, value);
    emit(s);
    return () => {
      s.rows.delete(id);
      s.picked.delete(id);
      emit(s);
    };
  }, [s, id, value]);
  return (
    <Checkbox
      aria-label={`Select ${label}`}
      checked={s.all || s.picked.has(id)}
      onCheckedChange={(on) => {
        if (s.all) {
          s.all = false;
          for (const [k, v] of s.rows) s.picked.set(k, v);
        }
        if (on) s.picked.set(id, value);
        else s.picked.delete(id);
        emit(s);
      }}
    />
  );
}

const n = (x: number) => x.toLocaleString("en-GB");

/** Unticks every row in a scope (the bulk menu's "Clear selection"). */
export function clearPicked(scope: string) {
  const s = storeOf(scope);
  s.picked.clear();
  s.all = false;
  emit(s);
}

/** The bar under a list once a row is ticked: what's selected, "Select all N matching", Enrich and Check buying intent. */
export function SelectionRunBar({
  scope,
  slug,
  canPay,
  noun,
  /** What the ticked values are. */
  of,
  total,
  allTarget,
  kinds = ["enrich", "intent"],
  extra,
  menuActions = [],
  matching,
}: {
  scope: string;
  slug: string;
  canPay: boolean;
  noun: [string, string];
  of: "company" | "contact";
  total: number;
  /** The run for "all matching" (the page's filters); without it only ticked rows run. */
  allTarget?: ManualTarget;
  kinds?: readonly ManualKind[];
  /**
   * More actions for the ticked rows (People: Add to list, Add to campaign, Export, Delete); with "all matching",
   * `values` are the rows on this page and `sel.all` says every matching row is meant (`sel.query`: the page's
   * search params, for actions that work them out themselves).
   */
  extra?: (values: string[], sel: { all: boolean; query?: string }) => ReactNode;
  /** Buttons in `extra` (marked data-bulk-action with these labels) the right-click menu offers too: "Add to list". */
  menuActions?: string[];
  /** The page's search params: offers "Select all N matching" for `extra`'s actions even without `allTarget`. */
  matching?: string;
}) {
  const s = useStore(scope);
  const bar = useRef<HTMLDivElement>(null);
  const values = [...new Set(s.picked.values())];
  const count = s.all ? total : values.length;
  if (!count) return null;
  const pageAll = !s.all && s.rows.size > 0 && s.picked.size === s.rows.size;
  // "All matching" without a run for it (People): the runs take this page's rows, and say so.
  const pageRows = [...new Set(s.rows.values())];
  const runValues = s.all && !allTarget ? pageRows : values;
  const target: ManualTarget = s.all && allTarget ? allTarget : of === "company" ? { company_ids: runValues.slice(0, 150) } : { contact_ids: runValues.slice(0, 150) };
  const what = s.all ? (allTarget ? `all ${n(total)} matching` : `the ${n(Math.min(pageRows.length, 150))} on this page`) : `${n(count)} ${count === 1 ? noun[0] : noun[1]}`;
  return (
    <div className="pointer-events-none sticky bottom-3 z-20 flex justify-center">
      <div ref={bar} role="region" aria-label="Selected" className="pointer-events-auto flex w-full max-w-3xl flex-wrap items-center gap-x-3 gap-y-2 rounded-card border border-line bg-surface p-3 shadow-md">
        <p className="tnum text-ui font-medium" aria-live="polite">
          {s.all ? `All ${n(total)} matching selected` : `${n(count)} selected`}
        </p>
        {pageAll && (allTarget || matching !== undefined) && total > s.rows.size ? (
          <button
            type="button"
            className="text-ui text-sage underline-offset-2 hover:underline"
            onClick={() => {
              s.all = true;
              emit(s);
            }}
          >
            Select all {n(total)} matching
          </button>
        ) : null}
        {!s.all && values.length > 150 ? <p className="text-meta text-amber">Runs on the first 150; use all matching for more.</p> : null}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {/* The same runs are the selection's right-click menu in the Mac app (a row inside a multi-row selection). */}
          <ManualRunButtons
            slug={slug}
            target={target}
            what={what}
            count={s.all ? (allTarget ? total : Math.min(pageRows.length, 150)) : Math.min(values.length, 150)}
            canPay={canPay}
            kinds={kinds}
            contextMenu={{
              kind: "bulk",
              label: `Actions for ${what}`,
              after: (
                <>
                  {menuActions.map((label) => (
                    <MenuItem
                      key={label}
                      // The bar's own button, once the menu has closed (its picker opens above the bar).
                      onClick={() => setTimeout(() => bar.current?.querySelector<HTMLElement>(`[data-bulk-action="${CSS.escape(label)}"]`)?.click(), 0)}
                    >
                      {label}…
                    </MenuItem>
                  ))}
                  <MenuItem onClick={() => clearPicked(scope)}>Clear selection</MenuItem>
                </>
              ),
            }}
          />
          {extra ? extra(s.all ? pageRows : values, { all: s.all, query: matching }) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              s.picked.clear();
              s.all = false;
              emit(s);
            }}
          >
            Clear
          </Button>
        </div>
      </div>
    </div>
  );
}
