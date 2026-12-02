"use client";

// The Time in role and Distance filters, shared by Leads › Find (the
// Directory) and Leads › People. Time in role: a preset with its count, or a
// custom range of start days with the app's own date pickers. Distance: a
// place from the offline place list (the app's combobox), a radius and the
// unit, miles or kilometres by the Mac's region with a switch.

import { useMemo, useState } from "react";
import {
  allPlaces,
  DISTANCE_CHOICES,
  fromKm,
  placeLabel,
  regionOfLocale,
  TIME_IN_ROLE_LABEL,
  TIME_IN_ROLE_PRESETS,
  toKm,
  unitForRegion,
  type DistanceUnit,
  type Near,
  type TimeInRole,
  type TimeInRolePreset,
} from "@climbos/leads/directory-fields";
import { Checkbox, Combobox, DatePicker, Segmented } from "@/components/ui";

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** Kilometres or miles for this Mac (its region), unless the filter says. */
export function defaultDistanceUnit(): DistanceUnit {
  const locale = typeof navigator !== "undefined" ? navigator.language : null;
  return unitForRegion(regionOfLocale(locale));
}

export function TimeInRolePicker({
  value,
  onChange,
  counts,
}: {
  value: TimeInRole | undefined;
  onChange: (v: TimeInRole | undefined) => void;
  /** Per preset, from the last search (absent while it loads). */
  counts?: Partial<Record<TimeInRolePreset, number>>;
}) {
  const custom = !!value && !("preset" in value);
  const [showCustom, setShowCustom] = useState(custom);
  const range = value && !("preset" in value) ? value : {};
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col" role="radiogroup" aria-label="Time in role">
        {TIME_IN_ROLE_PRESETS.map((preset) => {
          const on = !!value && "preset" in value && value.preset === preset;
          return (
            <label key={preset} className="flex min-h-7 cursor-pointer items-center gap-2 rounded-chip px-1 text-ui hover:bg-hover">
              <Checkbox checked={on} onCheckedChange={(c) => onChange(c ? { preset } : undefined)} aria-label={TIME_IN_ROLE_LABEL[preset]} />
              <span className="min-w-0 flex-1 truncate">{TIME_IN_ROLE_LABEL[preset]}</span>
              {counts ? <span className="tnum shrink-0 text-meta text-fg-2">{compact.format(counts[preset] ?? 0)}</span> : null}
            </label>
          );
        })}
      </div>
      {showCustom || custom ? (
        <div className="flex flex-col gap-1.5">
          <p className="text-meta font-medium text-fg-2">Started between</p>
          <div className="grid grid-cols-2 gap-2">
            <DatePicker
              size="sm"
              aria-label="Started on or after"
              placeholder="Any time"
              clearable
              value={range.from ?? ""}
              max={range.to}
              onValueChange={(from) => onChange(from || range.to ? { ...(from ? { from } : {}), ...(range.to ? { to: range.to } : {}) } : undefined)}
            />
            <DatePicker
              size="sm"
              aria-label="Started on or before"
              placeholder="Today"
              clearable
              value={range.to ?? ""}
              min={range.from}
              onValueChange={(to) => onChange(to || range.from ? { ...(range.from ? { from: range.from } : {}), ...(to ? { to } : {}) } : undefined)}
            />
          </div>
          <p className="text-meta text-fg-2">A start with only a year counts from 1 January, a month from its 1st.</p>
        </div>
      ) : (
        <button type="button" onClick={() => setShowCustom(true)} className="w-fit rounded-chip px-1 text-meta font-medium text-fg-2 hover:text-fg">
          Custom dates
        </button>
      )}
    </div>
  );
}

export function DistancePicker({ value, onChange }: { value: Near | undefined; onChange: (v: Near | undefined) => void }) {
  const [unit, setUnit] = useState<DistanceUnit>(value?.unit ?? defaultDistanceUnit());
  const places = useMemo(() => allPlaces().map((p, i) => ({ key: String(i), p })), []);
  const options = useMemo(() => places.map(({ key, p }) => ({ value: key, label: placeLabel(p), keywords: p.country })), [places]);
  const picked = value ? (places.find(({ p }) => Math.abs(p.lat - value.lat) < 0.006 && Math.abs(p.lng - value.lng) < 0.006)?.key ?? "") : "";
  const radius = value ? Math.round(fromKm(value.km, unit)) : 50;
  const set = (patch: { key?: string; radius?: number; unit?: DistanceUnit }) => {
    const u = patch.unit ?? unit;
    const key = patch.key ?? picked;
    const place = places.find((x) => x.key === key)?.p;
    if (!place) return onChange(undefined);
    const r = patch.radius ?? (patch.unit && value ? Math.round(fromKm(value.km, unit)) : radius);
    onChange({ lat: place.lat, lng: place.lng, km: Math.round(toKm(r, u) * 10) / 10, label: placeLabel(place), unit: u });
  };
  return (
    <div className="flex flex-col gap-2">
      <Combobox
        size="sm"
        aria-label="Place"
        placeholder="Choose a city"
        emptyText="No city by that name in the place list"
        options={options}
        value={picked}
        clearable
        onValueChange={(key) => (key ? set({ key }) : onChange(undefined))}
      />
      <div className="flex items-center gap-2">
        <Segmented
          size="sm"
          aria-label="Within"
          options={DISTANCE_CHOICES.map((d) => ({ value: String(d), label: <span className="tnum">{d}</span> }))}
          value={String(DISTANCE_CHOICES.includes(radius as (typeof DISTANCE_CHOICES)[number]) ? radius : "")}
          onValueChange={(v) => set({ radius: Number(v) })}
          disabled={!picked}
        />
        <Segmented
          size="sm"
          aria-label="Unit"
          options={[{ value: "km", label: "km" }, { value: "mi", label: "mi" }]}
          value={unit}
          onValueChange={(v) => {
            const u = v as DistanceUnit;
            setUnit(u);
            if (value) set({ unit: u, radius: DISTANCE_CHOICES.includes(radius as (typeof DISTANCE_CHOICES)[number]) ? radius : Math.round(fromKm(value.km, u)) });
          }}
        />
      </div>
      <p className="text-meta text-fg-2">From each person&apos;s location, kept to about 1 km. People without one aren&apos;t included.</p>
    </div>
  );
}
