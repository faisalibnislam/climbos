"use client";

import { detectableLift, planMean, planProportion, type Plan } from "@climbos/experiments";
import { useMemo, useState } from "react";
import type { FormState } from "@/app/actions";
import { createExperiment } from "@/app/experiment-actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Button, Card, ErrorText, Field, InfoTip, inputClass, Select, textareaClass } from "@/components/ui";
import { IconPlus, IconX } from "@/components/icons";
import { Tooltip } from "@/components/ui/tooltip";

type Version = { id: number; name: string; weight: string };

const numberOf = (v: string) => {
  const n = Number(v.replace(/[£$€,%\s]/g, ""));
  return v.trim() && Number.isFinite(n) ? n : null;
};

export function NewExperimentForm({ slug, planItems }: { slug: string; planItems: { id: string; title: string }[] }) {
  const { state, form } = useActionForm<FormState>(createExperiment);
  const [kind, setKind] = useState<"proportion" | "mean">("proportion");
  const [unit, setUnit] = useState("visitors");
  const [versions, setVersions] = useState<Version[]>([
    { id: 1, name: "Current version", weight: "50" },
    { id: 2, name: "", weight: "50" },
  ]);
  const [baseline, setBaseline] = useState("3");
  const [sd, setSd] = useState("");
  const [mde, setMde] = useState("20");
  const [power, setPower] = useState("80");
  const [alpha, setAlpha] = useState("5");
  const [daily, setDaily] = useState("");

  const planned = useMemo((): { plan: Plan | null; error: string | null } => {
    const b = numberOf(baseline);
    const m = numberOf(mde);
    if (b === null || m === null) return { plan: null, error: null };
    const common = { mde: m / 100, alpha: (numberOf(alpha) ?? 5) / 100, power: (numberOf(power) ?? 80) / 100, variations: versions.length, dailyUnits: numberOf(daily) };
    try {
      return { plan: kind === "mean" ? planMean({ ...common, baselineMean: b, sd: numberOf(sd) ?? 0 }) : planProportion({ ...common, baselineRate: b / 100 }), error: null };
    } catch (e) {
      return { plan: null, error: e instanceof Error ? e.message : "Check the numbers." };
    }
  }, [kind, baseline, sd, mde, alpha, power, daily, versions.length]);

  const { plan } = planned;
  const days = plan?.days != null ? Math.max(7, plan.days) : null;
  // What a month of their traffic could detect, to set expectations honestly.
  const monthLift = useMemo(() => {
    const d = numberOf(daily);
    const b = numberOf(baseline);
    if (kind !== "proportion" || !d || b === null) return null;
    return detectableLift(b / 100, Math.floor((d * 28) / versions.length), (numberOf(alpha) ?? 5) / 100, (numberOf(power) ?? 80) / 100);
  }, [kind, daily, baseline, alpha, power, versions.length]);

  const update = (id: number, patch: Partial<Version>) => setVersions((vs) => vs.map((v) => (v.id === id ? { ...v, ...patch } : v)));
  const evenSplit = (vs: Version[]) => {
    const each = Math.floor(1000 / vs.length) / 10;
    const first = Math.round((100 - each * (vs.length - 1)) * 10) / 10;
    return vs.map((v, i) => ({ ...v, weight: String(i === 0 ? first : each) }));
  };
  const totalWeight = versions.reduce((t, v) => t + (numberOf(v.weight) ?? 0), 0);

  return (
    <form {...form} className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex flex-col gap-6">
        <Card className="flex flex-col gap-4 p-4">
          <h2 className="text-section-title">The idea</h2>
          <Field label="Name">
            <input name="name" required maxLength={200} placeholder="Shorter quote form" className={inputClass} />
          </Field>
          <Field label="Hypothesis" hint="If we change …, then … will go up or down, because …">
            <textarea name="hypothesis" required minLength={10} maxLength={2000} placeholder="If we cut the quote form to three fields, more visitors will ask for a quote, because the current form asks for details they don't have yet." className={textareaClass} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Where it runs">
              <Select
                name="channel"
                aria-label="Where it runs"
                defaultValue="website"
                options={[
                  { value: "website", label: "Website" },
                  { value: "email", label: "Email" },
                  { value: "ad", label: "Ad" },
                  { value: "social", label: "Social post" },
                  { value: "offline", label: "In person" },
                  { value: "other", label: "Other" },
                ]}
              />
            </Field>
            {planItems.length ? (
              <Field label="From the growth plan" hint="Optional">
                <Select
                  name="plan_item_id"
                  aria-label="From the growth plan"
                  defaultValue=""
                  options={[{ value: "", label: "None" }, ...planItems.map((p) => ({ value: p.id, label: p.title }))]}
                />
              </Field>
            ) : null}
          </div>
        </Card>

        <Card className="flex flex-col gap-4 p-4">
          <h2 className="text-section-title">What decides it</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Metric">
              <input name="metric_name" required maxLength={120} placeholder="Quote requests" className={inputClass} />
            </Field>
            <Field label="Counted per">
              <input name="unit_name" value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={40} className={inputClass} />
            </Field>
            <Field label="Kind of metric">
              <Select
                name="metric_kind"
                aria-label="Kind of metric"
                value={kind}
                onValueChange={(v) => setKind(v as "proportion" | "mean")}
                options={[
                  { value: "proportion", label: "Yes or no (did they convert?)" },
                  { value: "mean", label: "An amount (order value, revenue)" },
                ]}
              />
            </Field>
            <Field label="Better when it">
              <Select
                name="direction"
                aria-label="Better when it"
                defaultValue="increase"
                options={[
                  { value: "increase", label: "Goes up" },
                  { value: "decrease", label: "Goes down (refunds, unsubscribes)" },
                ]}
              />
            </Field>
          </div>
        </Card>

        <Card className="flex flex-col gap-3 p-4">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-1.5 text-section-title">
              Versions
              <InfoTip>Version A is what happens today (the &quot;control&quot;). Every other version is a change you want to try against it.</InfoTip>
            </h2>
            <span className={`tnum text-meta ${Math.abs(totalWeight - 100) > 0.5 ? "text-amber" : "text-fg-2"}`}>Traffic split {Math.round(totalWeight * 10) / 10}%</span>
          </div>
          <p className="text-meta text-fg-2">Version A is what happens today. Traffic shares are scaled to add up to 100%.</p>
          {versions.map((v, i) => (
            <div key={v.id} className="flex items-center gap-2">
              <span className="tnum w-5 text-meta text-fg-2">{i === 0 ? "A" : String.fromCharCode(65 + i)}</span>
              <input name="variation_name" value={v.name} onChange={(e) => update(v.id, { name: e.target.value })} required maxLength={120} placeholder={i === 0 ? "Current version" : "What's different"} aria-label={`Version ${String.fromCharCode(65 + i)} name`} className={inputClass} />
              <div className="relative w-24 shrink-0">
                <input name="variation_weight" value={v.weight} onChange={(e) => update(v.id, { weight: e.target.value })} inputMode="decimal" aria-label="Share of traffic" className={`${inputClass} pr-6 text-right`} />
                <span className="pointer-events-none absolute right-2.5 top-2 text-meta text-fg-2">%</span>
              </div>
              <Tooltip content="Remove version">
                <button
                  type="button"
                  aria-label="Remove version"
                  disabled={versions.length <= 2}
                  onClick={() => setVersions((vs) => evenSplit(vs.filter((x) => x.id !== v.id)))}
                  className="grid size-8 shrink-0 place-items-center rounded-control text-fg-3 hover:bg-hover hover:text-fg disabled:opacity-45"
                >
                  <IconX />
                </button>
              </Tooltip>
            </div>
          ))}
          {versions.length < 6 ? (
            <div>
              <Button type="button" variant="ghost" size="sm" onClick={() => setVersions((vs) => evenSplit([...vs, { id: Math.max(...vs.map((x) => x.id)) + 1, name: "", weight: "0" }]))}>
                <IconPlus /> Add a version
              </Button>
            </div>
          ) : null}
        </Card>
      </div>

      <div className="flex flex-col gap-4 lg:sticky lg:top-6 lg:self-start">
        <Card className="flex flex-col gap-4 p-4">
          <h2 className="flex items-center gap-1.5 text-section-title">
            How much data it needs
            <InfoTip side="bottom">
              Smaller changes need more visitors to spot. &quot;Smallest change&quot; is the lift you care about; &quot;Chance to spot it&quot; is how sure you want to be of seeing it if it&apos;s there; &quot;False alarm&quot; is the risk of calling a winner that isn&apos;t one.
            </InfoTip>
          </h2>
          <div className="grid grid-cols-2 gap-3">
            <Field label={kind === "mean" ? "Average today" : "Rate today"} hint={kind === "mean" ? "Per " + (unit || "unit") : "% who convert"}>
              <input name="baseline" value={baseline} onChange={(e) => setBaseline(e.target.value)} inputMode="decimal" className={inputClass} />
            </Field>
            {kind === "mean" ? (
              <Field label="Spread" hint="How much it varies from one to the next">
                <input name="sd" value={sd} onChange={(e) => setSd(e.target.value)} inputMode="decimal" className={inputClass} />
              </Field>
            ) : null}
            <Field label="Smallest change" hint="% improvement worth knowing about">
              <input name="mde" value={mde} onChange={(e) => setMde(e.target.value)} inputMode="decimal" className={inputClass} />
            </Field>
            <Field label={`${unit ? unit[0]!.toUpperCase() + unit.slice(1) : "Units"} a day`} hint="Across all versions">
              <input name="daily_units" value={daily} onChange={(e) => setDaily(e.target.value)} inputMode="numeric" placeholder="e.g. 300" className={inputClass} />
            </Field>
            <Field label="Chance to spot it" hint="% (80 is usual)">
              <input name="power" value={power} onChange={(e) => setPower(e.target.value)} inputMode="decimal" className={inputClass} />
            </Field>
            <Field label="False alarm risk" hint="% (5 is usual)">
              <input name="alpha" value={alpha} onChange={(e) => setAlpha(e.target.value)} inputMode="decimal" className={inputClass} />
            </Field>
          </div>
          <div className="rounded-control border border-line bg-surface-2 p-3" aria-live="polite">
            {plan ? (
              <>
                <p className="figure text-figure">{plan.perVariation.toLocaleString("en-GB")}</p>
                <p className="text-meta text-fg-2">{unit || "units"} per version, {plan.total.toLocaleString("en-GB")} in all</p>
                <p className="mt-2 text-ui">
                  {days != null ? (
                    <>About <span className="font-medium">{days} days</span> at {Number(daily).toLocaleString("en-GB")} a day{plan.days != null && plan.days < 7 ? " (a full week at least, to cover weekdays and weekends)" : ""}.</>
                  ) : (
                    <span className="text-fg-2">Add daily {unit || "units"} to see how long it takes.</span>
                  )}
                </p>
                {days != null && days > 90 ? (
                  <p className="mt-2 text-meta text-amber">
                    That&apos;s a long time. Test a bigger change, pick a metric that happens more often, or run it as a before-and-after comparison instead.
                    {monthLift ? ` In four weeks your traffic can only detect a lift of about ${Math.round(monthLift * 100)}%.` : ""}
                  </p>
                ) : null}
              </>
            ) : (
              <p className="text-meta text-fg-2">{planned.error ?? "Enter today's rate and the change you'd want to detect."}</p>
            )}
          </div>
        </Card>
        <Card className="flex flex-col gap-3 p-4">
          <Field label="Decision rule" hint="Left blank, climbOS writes it from the plan above. It can't change once the experiment starts.">
            <textarea name="decision_rule" maxLength={2000} placeholder="Use the shorter form only if it clearly beats the current one once all the data is in." className={textareaClass} />
          </Field>
          <ErrorText>{state?.error}</ErrorText>
          <SubmitButton>Save as draft</SubmitButton>
          <p className="text-meta text-fg-2">Starting it needs an approval from an owner or editor.</p>
        </Card>
      </div>
    </form>
  );
}
