"use server";

import { parseResultsCsv, planMean, planProportion, type Plan } from "@climbos/experiments";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";
import { trashOne, withTrashed } from "@/lib/trash";

const s = (fd: FormData, k: string, max = 300) => String(fd.get(k) ?? "").trim().slice(0, max);
const num = (fd: FormData, k: string) => {
  const raw = s(fd, k, 40).replace(/[£$€,%\s]/g, "");
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
};

const CHANNELS = ["website", "email", "ad", "social", "offline", "other"];
const DECISIONS = ["ship", "keep_control", "iterate", "inconclusive"];

type Variation = { key: string; name: string; weight: number };

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(s(fd, "slug", 60));
  if (!ws || ws.role === "viewer") return null;
  return ws;
}

async function experimentFor(fd: FormData) {
  const ws = await editable(fd);
  if (!ws) return null;
  const supabase = await createClient();
  const { data } = await supabase
    .from("experiments")
    .select("id, metric_kind, variations, status")
    .eq("id", s(fd, "id", 60))
    .eq("workspace_id", ws.id)
    .maybeSingle();
  return data ? { ws, supabase, e: data as { id: string; metric_kind: "proportion" | "mean"; variations: Variation[]; status: string } } : null;
}

/** Sample size from the form, the same way the planner on the page computes it. */
function planFrom(fd: FormData, kind: string, variations: number): Plan | null {
  const baseline = num(fd, "baseline");
  const mde = num(fd, "mde");
  const common = {
    mde: (mde ?? 0) / 100,
    alpha: (num(fd, "alpha") ?? 5) / 100,
    power: (num(fd, "power") ?? 80) / 100,
    variations,
    dailyUnits: num(fd, "daily_units"),
  };
  try {
    if (baseline === null || mde === null) return null;
    return kind === "mean"
      ? planMean({ ...common, baselineMean: baseline, sd: num(fd, "sd") ?? 0 })
      : planProportion({ ...common, baselineRate: baseline / 100 });
  } catch {
    return null;
  }
}

export async function createExperiment(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can create experiments." };
  const name = s(fd, "name", 200);
  const hypothesis = s(fd, "hypothesis", 2000);
  const metric = s(fd, "metric_name", 120);
  if (!name) return { error: "Give the experiment a name." };
  if (hypothesis.length < 10) return { error: "Write the hypothesis: what you'll change, what you expect to happen and why." };
  if (!metric) return { error: "Name the metric that decides it, like \"quote requests\"." };
  const kind = s(fd, "metric_kind", 20) === "mean" ? "mean" : "proportion";

  const names = fd.getAll("variation_name").map((v) => String(v).trim().slice(0, 120));
  const weights = fd.getAll("variation_weight").map((v) => Number(String(v).replace(/[%\s]/g, "")));
  const rows = names.map((n, i) => ({ name: n, weight: weights[i] ?? 0 })).filter((v) => v.name);
  if (rows.length < 2) return { error: "Add at least two versions: the current one (control) and a change." };
  if (rows.length > 6) return { error: "Up to six versions at a time." };
  if (rows.some((v) => !(v.weight > 0))) return { error: "Every version needs a share of traffic above 0%." };
  const total = rows.reduce((t, v) => t + v.weight, 0);
  const variations: Variation[] = rows.map((v, i) => ({ key: i === 0 ? "control" : `v${i}`, name: v.name, weight: Math.round((v.weight / total) * 1e6) / 1e6 }));
  const drift = 1 - variations.reduce((t, v) => t + v.weight, 0);
  variations[0]!.weight = Math.round((variations[0]!.weight + drift) * 1e6) / 1e6;

  const plan = planFrom(fd, kind, variations.length);
  const minDays = 7;
  const days = plan?.days != null ? Math.max(minDays, plan.days) : null;
  const unit = s(fd, "unit_name", 40) || "visitors";
  const rule =
    s(fd, "decision_rule", 2000) ||
    (plan
      ? `Run until every version has ${plan.perVariation.toLocaleString("en-GB")} ${unit}${days ? ` (about ${days} days)` : ""} and at least ${minDays} days. Ship a change only if its 95% interval is entirely ${s(fd, "direction", 20) === "decrease" ? "below" : "above"} control; otherwise keep control.`
      : `Run for at least ${minDays} days. Ship a change only if climbOS's always-valid interval rules out no change; otherwise keep control.`);

  const supabase = await createClient();
  const user = await currentUser();
  const { data, error } = await supabase
    .from("experiments")
    .insert({
      workspace_id: ws.id,
      plan_item_id: s(fd, "plan_item_id", 60) || null,
      name,
      hypothesis,
      channel: CHANNELS.includes(s(fd, "channel", 20)) ? s(fd, "channel", 20) : "website",
      metric_name: metric,
      metric_kind: kind,
      metric_direction: s(fd, "direction", 20) === "decrease" ? "decrease" : "increase",
      unit_name: unit,
      variations,
      baseline_value: num(fd, "baseline"),
      mde: num(fd, "mde") !== null && num(fd, "mde")! > 0 ? num(fd, "mde")! / 100 : null,
      alpha: Math.min(0.2, Math.max(0.01, (num(fd, "alpha") ?? 5) / 100)),
      power: Math.min(0.99, Math.max(0.6, (num(fd, "power") ?? 80) / 100)),
      daily_units: num(fd, "daily_units") && num(fd, "daily_units")! > 0 ? Math.round(num(fd, "daily_units")!) : null,
      planned_units_per_variation: plan?.perVariation ?? null,
      planned_days: days,
      decision_rule: rule,
      created_by: user?.id,
    })
    .select("id")
    .single();
  if (error || !data) return { error: "We couldn't save the experiment. Check the fields and try again." };
  redirect(`/app/${ws.slug}/experiments/${data.id}`);
}

export async function requestExperimentStart(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  if (!ws) return;
  const supabase = await createClient();
  await supabase.rpc("request_experiment_start", { exp: s(fd, "id", 60) });
  refresh();
}

export async function deleteDraftExperiment(fd: FormData): Promise<void> {
  const ws = await editable(fd);
  if (!ws) return;
  const supabase = await createClient();
  const id = s(fd, "id", 60);
  // Drafts only, to the Trash for 30 days (migration 20261226500400).
  const item = /^[0-9a-f-]{36}$/i.test(id) ? await trashOne(supabase, ws.id, "experiment", id) : null;
  redirect(withTrashed(`/app/${ws.slug}/experiments`, item));
}

type ResultInsert = { workspace_id: string; experiment_id: string; day: string; variation_key: string; units: number; conversions: number; sum: number; sum_squares: number; source: string; created_by?: string };

export async function recordResults(_: FormState, fd: FormData): Promise<FormState> {
  const found = await experimentFor(fd);
  if (!found) return { error: "Only people on the team can record results." };
  const { ws, supabase, e } = found;
  if (e.status === "draft") return { error: "Start the experiment first." };
  const day = s(fd, "day", 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: "Choose the day these numbers are for." };
  const user = await currentUser();
  const rows: ResultInsert[] = [];
  for (const v of e.variations) {
    const units = num(fd, `units_${v.key}`);
    if (units === null) continue;
    if (!Number.isInteger(units) || units < 0) return { error: `${v.name}: enter a whole number of units.` };
    let conversions = 0;
    let sum: number;
    let sumSquares: number;
    if (e.metric_kind === "proportion") {
      conversions = num(fd, `conversions_${v.key}`) ?? 0;
      if (conversions < 0 || conversions > units) return { error: `${v.name}: conversions must be between 0 and ${units}.` };
      sum = conversions;
      sumSquares = conversions;
    } else {
      // Owners know the average and spread more often than raw sums of squares.
      const avg = num(fd, `average_${v.key}`) ?? 0;
      const sd = num(fd, `sd_${v.key}`) ?? 0;
      if (sd < 0) return { error: `${v.name}: the spread can't be negative.` };
      sum = units * avg;
      sumSquares = Math.max(0, (units - 1) * sd * sd + units * avg * avg);
    }
    rows.push({ workspace_id: ws.id, experiment_id: e.id, day, variation_key: v.key, units, conversions, sum, sum_squares: sumSquares, source: "manual", created_by: user?.id });
  }
  if (!rows.length) return { error: "Enter the units for at least one version." };
  const { error } = await supabase.from("experiment_results").upsert(rows, { onConflict: "experiment_id,day,variation_key" });
  if (error) return { error: error.message.includes("between the start") ? "That day is before the experiment started or in the future." : "We couldn't save these numbers." };
  refresh();
  return { ok: `Saved ${day}` };
}

export async function importResultsCsv(_: FormState, fd: FormData): Promise<FormState> {
  const found = await experimentFor(fd);
  if (!found) return { error: "Only people on the team can record results." };
  const { ws, supabase, e } = found;
  if (e.status === "draft") return { error: "Start the experiment first." };
  const { rows, errors } = parseResultsCsv(String(fd.get("csv") ?? "").slice(0, 500_000), e.variations);
  if (!rows.length) return { error: errors[0] ?? "Paste at least one row: date, variation, units, conversions." };
  const user = await currentUser();
  const { error } = await supabase.from("experiment_results").upsert(
    rows.map((r) => ({
      workspace_id: ws.id,
      experiment_id: e.id,
      day: r.day,
      variation_key: r.variationKey,
      units: r.units,
      conversions: r.conversions,
      sum: r.sum,
      sum_squares: r.sumSquares,
      source: "csv",
      created_by: user?.id,
    })),
    { onConflict: "experiment_id,day,variation_key" },
  );
  if (error) return { error: error.message.includes("between the start") ? "Some rows are dated before the experiment started or in the future." : "We couldn't import these rows." };
  refresh();
  const skipped = errors.length ? ` Skipped ${errors.length}: ${errors.slice(0, 3).join(" ")}` : "";
  return { ok: `Imported ${rows.length} row${rows.length === 1 ? "" : "s"}.${skipped}` };
}

export async function stopExperiment(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only people on the team can stop experiments." };
  const decision = s(fd, "decision", 20);
  if (!DECISIONS.includes(decision)) return { error: "Choose a decision." };
  const reasoning = s(fd, "reasoning", 4000);
  if (reasoning.length < 10) return { error: "Write down why, in a sentence or two. It's what the next experiment learns from." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("stop_experiment", { exp: s(fd, "id", 60), decision_in: decision, reasoning });
  if (error) return { error: "We couldn't record the decision." };
  refresh();
  return { ok: "Decision recorded" };
}
