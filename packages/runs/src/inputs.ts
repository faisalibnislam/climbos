// Reading what the owner entered on the run screen, generically: every input
// kind maps to form fields named after its key, and what's missing before
// Start is worked out from the specs alone.
//
// Field names (the run screen renders these):
//   in:<key>             choice, text, longtext, number, date: one value
//                        multi: one value per ticked option
//   add:<key>            multi: extra values the owner typed, comma separated
//   in:<key>             budget: an amount in major units ("150" or "150.50")
//   row:<key>:<rowId>    rows: that row's choice or date

import type { InputSpec, PlanFacts } from "./types";

export type FormLike = { get(name: string): unknown; getAll(name: string): unknown[] };

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** A params patch from the submitted form, for the inputs shown. Connections and files are not read here. */
export function readInputValues(specs: readonly InputSpec[], form: FormLike): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const s of specs) {
    const name = `in:${s.key}`;
    switch (s.kind) {
      case "choice":
      case "text":
      case "longtext":
      case "date": {
        const v = form.get(name);
        if (v !== null && v !== undefined) patch[s.key] = str(v);
        break;
      }
      case "number": {
        const v = str(form.get(name)).replace(/[, ]/g, "");
        if (v) patch[s.key] = Number(v);
        break;
      }
      case "budget": {
        const v = str(form.get(name)).replace(/[^0-9.]/g, "");
        if (v) patch[s.key] = Math.round(Number(v) * 100);
        break;
      }
      case "multi": {
        const picked = form.getAll(name).map(str).filter(Boolean);
        const added = str(form.get(`add:${s.key}`))
          .split(/[,\n]/)
          .map((x) => x.trim())
          .filter(Boolean);
        patch[s.key] = [...picked, ...added];
        break;
      }
      case "rows": {
        const out: Record<string, string> = {};
        for (const r of s.rows ?? []) {
          const v = str(form.get(`row:${s.key}:${r.id}`));
          if (v) out[r.id] = v;
        }
        patch[s.key] = out;
        break;
      }
      case "file":
      case "connection":
        break;
    }
  }
  return patch;
}

const empty = (v: unknown) =>
  v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0);

/** Whether a connection input is satisfied by the workspace's connections. */
export const connected = (s: InputSpec, facts: Pick<PlanFacts, "connections">) => (s.providers ?? []).some((p) => facts.connections[p] === "connected");

/** The inputs that still need the owner before Start (plan phase only). */
export function missingInputs(specs: readonly InputSpec[], params: Record<string, unknown>, facts: Pick<PlanFacts, "connections">): InputSpec[] {
  return specs.filter((s) => {
    if ((s.phase ?? "plan") !== "plan" || !s.required) return false;
    if (s.kind === "connection") return !connected(s, facts);
    return empty(params[s.key]);
  });
}

/** Inputs the planner guessed that the owner hasn't confirmed yet. */
export const unconfirmed = (specs: readonly InputSpec[]) => specs.filter((s) => s.guessed);

/** A budget in minor units, shown as major units ("150.00"). */
export const budgetText = (cents: unknown) => (typeof cents === "number" && Number.isFinite(cents) ? (cents / 100).toFixed(2) : "");
