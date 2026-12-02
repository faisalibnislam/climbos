"use client";

// Leads › Scoring › Monitoring and alerts. Saves itself (one save for the whole
// set, after a pause). Only the Owner and Admins change it; Members see it
// read-only. Signal kinds on or off stay in "Buying intent" above, and the
// keywords here are the same ones (job posts and headlines are matched to them).

import { useState } from "react";
import { saveMonitoringRules } from "@/app/intel-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { Button, Combobox, NumberInput, Segmented, Select, Switch } from "@/components/ui";
import { inputClass } from "@/components/ui/styles";
import {
  ALERT_LEVELS,
  ALERT_LEVEL_LABEL,
  ALERT_TYPES,
  ALERT_TYPE_HELP,
  ALERT_TYPE_LABEL,
  FREQUENCY_LABEL,
  MONITOR_FREQUENCIES,
  MONITOR_SCOPES,
  MONITOR_SCOPE_LABEL,
  type AlertLevel,
  type AlertRules,
  type AlertType,
  type MonitorFrequency,
  type MonitorRules,
  type MonitorScope,
  TECH_GAPS,
  TECH_GAP_LABEL,
  type TechGap,
} from "@climbos/leads/intel";

type Option = { id: string; name: string };
type Values = { monitor: MonitorRules; alerts: AlertRules; keywords: string[] };

const words = (s: string) =>
  s
    .split(/[\n,;]/)
    .map((x) => x.trim())
    .filter(Boolean);

function Chips({ items, chosen, onToggle, disabled, label }: { items: { id: string; label: string }[]; chosen: string[]; onToggle: (id: string) => void; disabled: boolean; label: string }) {
  if (!items.length) return <p className="text-meta text-fg-2">None yet.</p>;
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {items.map((i) => {
        const on = chosen.includes(i.id);
        return (
          <button
            key={i.id}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onToggle(i.id)}
            className={`h-7 rounded-chip px-2 text-meta ring-1 transition-colors disabled:opacity-60 ${on ? "bg-lime-soft font-medium text-sage ring-sage/40" : "text-fg-2 ring-line hover:bg-hover"}`}
          >
            {i.label}
          </button>
        );
      })}
    </div>
  );
}

function WordsField({ label, hint, value, onChange, disabled }: { label: string; hint: string; value: string[]; onChange: (v: string[]) => void; disabled: boolean }) {
  const [text, setText] = useState(value.join(", "));
  return (
    <label className="flex flex-col gap-1">
      <span className="text-ui">{label}</span>
      <input
        className={inputClass}
        value={text}
        disabled={disabled}
        placeholder="Comma-separated"
        onChange={(e) => {
          setText(e.target.value);
          onChange(words(e.target.value));
        }}
      />
      <span className="text-meta text-fg-2">{hint}</span>
    </label>
  );
}

export function MonitoringForm({
  slug,
  canAdmin,
  initial,
  lists,
  topics,
  companies,
  companyOptions,
  categories,
}: {
  slug: string;
  workspaceId: string;
  canAdmin: boolean;
  initial: Values;
  lists: Option[];
  topics: Option[];
  companies: Option[];
  companyOptions: Option[];
  categories: { id: string; label: string }[];
}) {
  const [v, setV] = useState<Values>(initial);
  const [names, setNames] = useState(() => new Map([...companyOptions, ...companies].map((c) => [c.id, c.name])));
  const auto = useAutosave<Values>({
    initial,
    save: (x) => saveMonitoringRules(slug, x.monitor, { types: x.alerts.types, score_jump: x.alerts.scoreJump }, x.keywords),
    delay: 800,
    // The assistant (or a teammate) changed the rules: show them when nothing here waits to be saved.
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    onExternalChange: setV,
  });
  const disabled = !canAdmin;
  const update = (next: Values) => {
    setV(next);
    auto.change(next);
  };
  const setMonitor = <K extends keyof MonitorRules>(k: K, value: MonitorRules[K]) => update({ ...v, monitor: { ...v.monitor, [k]: value } });
  const toggle = (k: "lists" | "topics" | "categories" | "tech_missing", id: string) => {
    const now = v.monitor[k] as string[];
    setMonitor(k, (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]) as never);
  };
  const setType = (t: AlertType, rule: Partial<{ on: boolean; min: AlertLevel }>) => update({ ...v, alerts: { ...v.alerts, types: { ...v.alerts.types, [t]: { ...v.alerts.types[t], ...rule } } } });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between gap-3">
        <p className="text-meta text-fg-2">{canAdmin ? "Changes save on their own." : "Only the Owner and Admins can change these."}</p>
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </div>

      <div className="flex flex-col gap-3">
        <p className="text-ui font-medium">Which companies</p>
        <Segmented
          aria-label="Which companies"
          options={MONITOR_SCOPES.map((s) => ({ value: s, label: s === "tracked" ? "Tracked" : s === "lists" ? "Lists" : "All" }))}
          value={v.monitor.scope}
          onValueChange={(s) => setMonitor("scope", s as MonitorScope)}
          disabled={disabled}
        />
        <p className="text-meta text-fg-2">{MONITOR_SCOPE_LABEL[v.monitor.scope]}.</p>
        {v.monitor.scope === "lists" ? <Chips label="Lists" items={lists.map((l) => ({ id: l.id, label: l.name }))} chosen={v.monitor.lists} onToggle={(id) => toggle("lists", id)} disabled={disabled} /> : null}
        <div className="flex flex-col gap-1.5">
          <span className="text-ui">Always watch</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {v.monitor.companies.map((id) => (
              <span key={id} className="inline-flex h-7 items-center gap-1 rounded-chip bg-hover px-2 text-meta">
                {names.get(id) ?? "Company"}
                {disabled ? null : (
                  <Button type="button" variant="ghost" size="sm" aria-label={`Stop always watching ${names.get(id) ?? "this company"}`} onClick={() => setMonitor("companies", v.monitor.companies.filter((x) => x !== id))}>
                    ×
                  </Button>
                )}
              </span>
            ))}
          </div>
          {disabled ? null : (
            <Combobox
              aria-label="Add a company to always watch"
              placeholder="Add a company…"
              size="sm"
              className="max-w-xs"
              options={companyOptions.filter((c) => !v.monitor.companies.includes(c.id)).map((c) => ({ value: c.id, label: c.name }))}
              value=""
              onValueChange={(id) => {
                if (!id) return;
                const c = companyOptions.find((x) => x.id === id);
                if (c) setNames(new Map(names).set(c.id, c.name));
                setMonitor("companies", [...v.monitor.companies, id]);
              }}
            />
          )}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <WordsField label="Industries" hint="Only companies whose category or industry mentions one." value={v.monitor.industries} onChange={(x) => setMonitor("industries", x)} disabled={disabled} />
        <WordsField label="Locations" hint="Country codes (GB, US) or cities." value={v.monitor.locations} onChange={(x) => setMonitor("locations", x)} disabled={disabled} />
        <WordsField label="Technologies" hint="Only companies using one of these now." value={v.monitor.technologies} onChange={(x) => setMonitor("technologies", x)} disabled={disabled} />
        <WordsField label="Using all of" hint="Only companies using every one of these." value={v.monitor.technologies_all} onChange={(x) => setMonitor("technologies_all", x)} disabled={disabled} />
        <WordsField label="Not using" hint="Only companies whose site was read and shows none of these." value={v.monitor.technologies_none} onChange={(x) => setMonitor("technologies_none", x)} disabled={disabled} />
        <label className="flex flex-col gap-1">
          <span className="text-ui">Versions</span>
          <Select
            aria-label="Only companies with an outdated version"
            options={[
              { value: "", label: "Any versions" },
              { value: "any", label: "Something outdated or past end of life" },
              { value: "eol", label: "Something past its end of life" },
            ]}
            value={v.monitor.tech_outdated ?? ""}
            onValueChange={(x) => setMonitor("tech_outdated", x === "any" || x === "eol" ? x : null)}
            disabled={disabled}
          />
          <span className="text-meta text-fg-2">Versions read on their pages with confidence.</span>
        </label>
        <WordsField label="Competitors" hint="Domains to watch for switching posts; empty watches all of Grow's competitors." value={v.monitor.competitors} onChange={(x) => setMonitor("competitors", x.map((d) => d.toLowerCase()))} disabled={disabled} />
        <WordsField label="Keywords" hint="Job posts and headlines are matched to these (shared with Buying intent)." value={v.keywords} onChange={(x) => update({ ...v, keywords: x })} disabled={disabled} />
        <label className="flex flex-col gap-1">
          <span className="text-ui">How often</span>
          <Select
            aria-label="How often the scheduled checks run"
            options={MONITOR_FREQUENCIES.map((f) => ({ value: f, label: FREQUENCY_LABEL[f] }))}
            value={v.monitor.frequency}
            onValueChange={(f) => setMonitor("frequency", f as MonitorFrequency)}
            disabled={disabled}
          />
          <span className="text-meta text-fg-2">How long a checked company rests before the site and register checks look again.</span>
        </label>
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-ui font-medium">Missing on their site</p>
        <p className="text-meta text-fg-2">Only companies whose site was read and shows none of these; a site not read yet isn&apos;t missing anything.</p>
        <Chips label="Missing on their site" items={TECH_GAPS.map((g) => ({ id: g, label: TECH_GAP_LABEL[g as TechGap] }))} chosen={v.monitor.tech_missing} onToggle={(id) => toggle("tech_missing", id)} disabled={disabled} />
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-ui font-medium">Intent topics</p>
        <p className="text-meta text-fg-2">Only companies linked to one of these; none chosen watches every topic.</p>
        <Chips label="Intent topics" items={topics.map((t) => ({ id: t.id, label: t.name }))} chosen={v.monitor.topics} onToggle={(id) => toggle("topics", id)} disabled={disabled} />
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-ui font-medium">Signal categories</p>
        <p className="text-meta text-fg-2">Checks and alerts for these categories only; none chosen watches them all.</p>
        <Chips label="Signal categories" items={categories} chosen={v.monitor.categories} onToggle={(id) => toggle("categories", id)} disabled={disabled} />
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-ui font-medium">Alerts</p>
        <ul className="flex flex-col divide-y divide-line rounded-card ring-1 ring-line">
          {ALERT_TYPES.map((t) => (
            <li key={t} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
              <span className="flex min-w-0 flex-1 basis-60 flex-col">
                <span className="text-ui">{ALERT_TYPE_LABEL[t]}</span>
                <span className="text-meta text-fg-2">{ALERT_TYPE_HELP[t]}</span>
              </span>
              <span className="flex max-w-full flex-wrap items-center gap-3">
                {t === "score_jump" ? (
                  <span className="flex items-center gap-1.5 text-meta text-fg-2">
                    Jump of
                    <NumberInput aria-label="Points that count as a sharp jump" size="sm" min={5} max={60} value={v.alerts.scoreJump} disabled={disabled} onValueChange={(n) => update({ ...v, alerts: { ...v.alerts, scoreJump: Number(n) || 20 } })} />
                    points
                  </span>
                ) : null}
                {t === "intent_band" ? null : (
                  <Select
                    aria-label={`${ALERT_TYPE_LABEL[t]}: lowest strength`}
                    size="sm"
                    options={ALERT_LEVELS.map((l) => ({ value: l, label: `${ALERT_LEVEL_LABEL[l]} and up` }))}
                    value={v.alerts.types[t].min}
                    onValueChange={(l) => setType(t, { min: l as AlertLevel })}
                    disabled={disabled || !v.alerts.types[t].on}
                  />
                )}
                <Switch aria-label={`${ALERT_TYPE_LABEL[t]} alerts`} checked={v.alerts.types[t].on} onCheckedChange={(on) => setType(t, { on })} disabled={disabled} />
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
