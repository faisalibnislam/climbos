"use client";

import { useState } from "react";
import { saveLeadSettings } from "@/app/leads-enrich-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { Banner, Field, NumberInput, Switch, inputClass } from "@/components/ui";

export type LeadSettingsValues = {
  categories: string;
  locations: string;
  tech: string;
  minPeople: string;
  maxPeople: string;
  allowPaid: boolean;
  cap: string;
  enrichPhone: boolean;
};

/** This month's paid web searches, by use, with the cap (public.web_search_usage_month). */
export type SearchUsage = { cap: number; used: number; byPurpose: { label: string; count: number }[] };

/** Whole numbers 0 to 100,000, or empty. */
const count = (v: string) => !v.trim() || (/^\d{1,6}$/.test(v.trim()) && Number(v) <= 100000);

/**
 * Lead scoring targets. Every field saves itself (after a pause in typing, or
 * at once for the switch); there is no Save button. Scores don't change on
 * every keystroke: once the targets are right, "Re-score companies" updates
 * them all.
 */
export function LeadSettingsForm({
  slug,
  values,
  isOwner,
  paidAvailable,
  paidSpent,
  phoneCost,
  searches,
}: {
  slug: string;
  values: LeadSettingsValues;
  isOwner: boolean;
  /** A paid lookup provider (BetterContact) is set up in Admin › API keys; without one the paid options are hidden. */
  paidAvailable: boolean;
  paidSpent: number;
  /** Credits one phone number found costs. */
  phoneCost: number;
  searches: SearchUsage | null;
}) {
  const [v, setV] = useState(values);
  const [changed, setChanged] = useState(false);
  const auto = useAutosave<string>({
    initial: JSON.stringify(values),
    delay: 600,
    // The assistant's "set limits" (or a teammate) changed them: show the stored values.
    onExternalChange: (json) => setV(JSON.parse(json) as LeadSettingsValues),
    validate: (json) => {
      const x = JSON.parse(json) as LeadSettingsValues;
      if (!count(x.minPeople) || !count(x.maxPeople)) return "Team sizes must be whole numbers.";
      if (x.minPeople && x.maxPeople && Number(x.minPeople) > Number(x.maxPeople)) return "The smallest team is bigger than the biggest.";
      if (!count(x.cap)) return "The monthly cap must be a whole number.";
      return null;
    },
    save: async (json) => {
      const x = JSON.parse(json) as LeadSettingsValues;
      const fd = new FormData();
      fd.set("slug", slug);
      fd.set("categories", x.categories);
      fd.set("locations", x.locations);
      fd.set("tech", x.tech);
      fd.set("min_people", x.minPeople);
      fd.set("max_people", x.maxPeople);
      if (x.allowPaid) fd.set("allow_paid_lookups", "on");
      fd.set("monthly_paid_cap_credits", x.cap);
      if (x.enrichPhone) fd.set("enrich_phone", "on");
      fd.set("rescore", "0");
      const r = await saveLeadSettings(undefined, fd);
      if (r?.error) return { error: r.error };
      setChanged(true);
      return { ok: true };
    },
  });
  const set = <K extends keyof LeadSettingsValues>(k: K, val: LeadSettingsValues[K], now = false) => {
    const next = { ...v, [k]: val };
    setV(next);
    if (now) void auto.commit(JSON.stringify(next));
    else auto.change(JSON.stringify(next));
  };
  const blur = () => void auto.flush();
  const invalid = auto.state.status === "invalid" ? auto.state.message : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-ui font-medium">Your targets</h3>
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </div>
      <Field label="Categories you sell to" hint="Comma separated, like dentist, vet, physiotherapist. Empty uses your business profile.">
        <input value={v.categories} onChange={(e) => set("categories", e.target.value)} onBlur={blur} className={inputClass} />
      </Field>
      <Field label="Locations" hint="Cities, regions or countries.">
        <input value={v.locations} onChange={(e) => set("locations", e.target.value)} onBlur={blur} className={inputClass} />
      </Field>
      <Field label="Tools they use" hint="Website tools you look for, like WordPress or Shopify.">
        <input value={v.tech} onChange={(e) => set("tech", e.target.value)} onBlur={blur} className={inputClass} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Smallest team" hint="People listed on their site.">
          <NumberInput min={0} value={v.minPeople} onValueChange={(n) => set("minPeople", n === null ? "" : String(n))} />
        </Field>
        <Field label="Biggest team">
          <NumberInput min={0} value={v.maxPeople} onValueChange={(n) => set("maxPeople", n === null ? "" : String(n))} />
        </Field>
      </div>
      {invalid ? (
        <p role="alert" className="text-meta text-red">
          {invalid}
        </p>
      ) : null}

      {paidAvailable ? (
        <div className="flex flex-col gap-3 border-t border-line pt-4">
          <h3 className="text-ui font-medium">Paid email lookups</h3>
          <Switch
            checked={v.allowPaid}
            onCheckedChange={(on) => set("allowPaid", on, true)}
            disabled={!isOwner}
            label="Allow paid lookups"
            description={`Tried only when the free sources find no checked email, within your monthly cap.${isOwner ? "" : " Only an Owner or Admin can change this."}`}
          />
          <Switch
            checked={v.enrichPhone}
            onCheckedChange={(on) => set("enrichPhone", on, true)}
            disabled={!isOwner || !v.allowPaid}
            label="Also find phone numbers"
            description={`Paid: ${phoneCost.toLocaleString("en-GB")} credits for each phone number found, nothing when none is. Needs paid lookups on.`}
          />
          <Field label="Monthly cap (credits)" hint={`Used this month: ${paidSpent.toLocaleString("en-GB")}.`}>
            <NumberInput min={0} max={100000} value={v.cap} onValueChange={(n) => set("cap", n === null ? "0" : String(n))} disabled={!isOwner} className="w-40" />
          </Field>
        </div>
      ) : null}

      {searches ? (
        <div className="flex flex-col gap-2 border-t border-line pt-4">
          <h3 className="text-ui font-medium">Web searches this month</h3>
          <p className="text-meta text-fg-2">
            <span className="tnum">{searches.used.toLocaleString("en-GB")}</span> of <span className="tnum">{searches.cap.toLocaleString("en-GB")}</span>. Answers
            climbOS already has don&apos;t count.
          </p>
          {searches.byPurpose.length ? (
            <ul className="flex flex-col gap-1">
              {searches.byPurpose.map((p) => (
                <li key={p.label} className="flex gap-2 text-meta">
                  <span className="tnum w-10 shrink-0 text-right text-fg">{p.count.toLocaleString("en-GB")}</span>
                  <span className="text-fg-2">{p.label}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {changed ? (
        <Banner tone="info">Scores still use your old targets. Press Re-score companies when you&apos;re done.</Banner>
      ) : null}
    </div>
  );
}
