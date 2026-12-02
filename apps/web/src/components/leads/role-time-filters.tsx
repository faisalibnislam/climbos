"use client";

// The Time in role and Distance filters, shared by Leads › Find (the
// Directory) and Leads › People. Time in role: a preset with its count, or a
// custom range of start days with the app's own date pickers. Distance: a
// place from the offline place list (the app's combobox), a radius and the
// unit, miles or kilometres by the Mac's region with a switch.

import { useEffect, useMemo, useState } from "react";
import {
  allPlaces,
  DISTANCE_CHOICES,
  findPlaces,
  loadPlaces,
  placesLoaded,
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
import { PendingProgress } from "@/components/progress";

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
  // GeoNames' list loads the first time the picker shows (a separate chunk, not part of idle memory).
  const [ready, setReady] = useState(placesLoaded());
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (ready) return;
    let live = true;
    loadPlaces()
      .then(() => live && setReady(true))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [ready]);
  const keyOf = (lat: number, lng: number) => `${lat},${lng}`;
  const found = useMemo(() => (ready ? (query.trim() ? findPlaces(query, 30) : allPlaces(30)) : []), [ready, query]);
  const byKey = useMemo(() => new Map(found.map((p) => [keyOf(p.lat, p.lng), p])), [found]);
  const picked = value ? keyOf(value.lat, value.lng) : "";
  const options = useMemo(() => {
    const list = found.map((p) => ({ value: keyOf(p.lat, p.lng), label: placeLabel(p), hint: compact.format(p.pop) }));
    // The chosen place stays shown whatever is typed.
    if (value && !byKey.has(picked)) list.unshift({ value: picked, label: value.label || "Chosen place", hint: "" });
    return list;
  }, [found, byKey, value, picked]);
  const radius = value ? Math.round(fromKm(value.km, unit)) : 50;
  const set = (patch: { key?: string; radius?: number; unit?: DistanceUnit }) => {
    const u = patch.unit ?? unit;
    const key = patch.key ?? picked;
    const place = byKey.get(key);
    const at = place ? { lat: place.lat, lng: place.lng, label: placeLabel(place) } : value && key === picked ? { lat: value.lat, lng: value.lng, label: value.label } : null;
    if (!at) return onChange(undefined);
    const r = patch.radius ?? (patch.unit && value ? Math.round(fromKm(value.km, unit)) : radius);
    onChange({ ...at, km: Math.round(toKm(r, u) * 10) / 10, unit: u });
  };
  return (
    <div className="flex flex-col gap-2">
      <Combobox
        size="sm"
        aria-label="Place"
        placeholder={ready ? "Choose a city or town" : "Loading the place list…"}
        emptyText={ready ? "No city or town of 15,000 people or more by that name" : "Loading the place list…"}
        options={options}
        value={picked}
        clearable
        filter={null}
        limit={30}
        onInputValueChange={setQuery}
        onValueChange={(key) => (key ? set({ key }) : onChange(undefined))}
      />
      {!ready && !failed ? <PendingProgress pending stages={["Loading the place list"]} expectedMs={800} /> : null}
      {failed ? <p className="text-meta text-red">The place list didn&apos;t load. Close the filter and open it again.</p> : null}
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
      <p className="text-meta text-fg-2">From each person&apos;s location, kept to about 1 km. People without one aren&apos;t included. Places from GeoNames (CC BY 4.0).</p>
    </div>
  );
}
