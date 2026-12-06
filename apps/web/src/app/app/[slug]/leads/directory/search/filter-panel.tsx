"use client";

// The left filter panel: collapsible sections with an active-filter count
// each. Facet counts come from the last search, so they follow the other filters.

import { useState, type ReactNode } from "react";
import { Checkbox, Disclosure, NumberInput } from "@/components/ui";
import { DatePicker } from "@/components/ui/date-picker";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import {
  COMMON_TITLES,
  DEPARTMENTS,
  EMAIL_STATUSES,
  EMPLOYEE_BANDS,
  REVENUE_BANDS,
  SECTION_LABEL,
  SENIORITIES,
  bandsInRange,
  clearAll,
  clearSection,
  countryLabel,
  departmentLabel,
  emailStatusLabel,
  formatCompact,
  humanise,
  normaliseFilters,
  rangeFromBands,
  sectionCounts,
  seniorityLabel,
  type Band,
  type CompanyFilters,
  type DirectorySearchFilters,
  type FacetBucket,
  type FacetName,
  type Facets,
  type IncludeExclude,
  type NumberRange,
  type Option,
  type PersonFilters,
  type SectionId,
} from "@/lib/directory-search";
import { CountBadge } from "./parts";
import { DistancePicker, TimeInRolePicker } from "@/components/leads/role-time-filters";
import { TermInput, type Suggestion } from "./term-input";

// Places people can be searched in (the Directory leaves out the EU, EEA, UK and Switzerland).
const COUNTRY_CODES = ["US", "CA", "AU", "NZ", "IN", "SG", "AE", "IL", "ZA", "NG", "MX", "BR", "AR", "CO", "CL", "PH", "JP", "KR", "HK", "MY", "ID", "PK", "TR", "SA"];

type Props = {
  filters: DirectorySearchFilters;
  onChange: (next: DirectorySearchFilters) => void;
  facets: Facets;
  /** In the narrow-screen sheet, which has its own "Filters" title. */
  inSheet?: boolean;
  /** Which sections are open (the search counts only theirs), and opening or closing one. Uncontrolled without. */
  open?: ReadonlySet<SectionId>;
  onOpenChange?: (section: SectionId, open: boolean) => void;
};

const countsOf = (buckets: FacetBucket[] | undefined) => new Map((buckets ?? []).map((b) => [b.value, b.count]));

/** The static options plus any value the facet knows, with counts. */
function withFacet(options: Option[], buckets: FacetBucket[] | undefined, labelOf: (v: string) => string): (Option & { count?: number })[] {
  const counts = countsOf(buckets);
  const known = new Set(options.map((o) => o.value));
  const extra = (buckets ?? []).filter((b) => !known.has(b.value)).map((b) => ({ value: b.value, label: labelOf(b.value) }));
  return [...options, ...extra].map((o) => ({ ...o, count: buckets ? (counts.get(o.value) ?? 0) : undefined }));
}

function suggestionsFrom(buckets: FacetBucket[] | undefined, labelOf: (v: string) => string = (v) => v, extra: string[] = []): Suggestion[] {
  const out = new Map<string, Suggestion>();
  for (const b of buckets ?? []) out.set(b.value.toLowerCase(), { value: b.value, label: labelOf(b.value), count: b.count });
  for (const v of extra) if (!out.has(v.toLowerCase())) out.set(v.toLowerCase(), { value: v, label: labelOf(v) });
  return [...out.values()];
}

function toggle(list: string[] | undefined, value: string, on: boolean): string[] {
  const cur = list ?? [];
  return on ? (cur.includes(value) ? cur : [...cur, value]) : cur.filter((v) => v !== value);
}

function CheckRow({ label, count, checked, onChange }: { label: string; count?: number; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex min-h-7 cursor-pointer items-center gap-2 rounded-chip px-1 text-ui hover:bg-hover">
      <Checkbox checked={checked} onCheckedChange={onChange} aria-label={label} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {typeof count === "number" ? <span className="tnum shrink-0 text-meta text-fg-2">{formatCompact(count)}</span> : null}
    </label>
  );
}

function CheckList({ options, values, onChange, limit = 8 }: { options: (Option & { count?: number })[]; values: string[] | undefined; onChange: (v: string[]) => void; limit?: number }) {
  const [all, setAll] = useState(false);
  // Chosen ones always show; then the rest by count.
  const sorted = [...options].sort((a, b) => Number(values?.includes(b.value)) - Number(values?.includes(a.value)) || (b.count ?? 0) - (a.count ?? 0));
  const shown = all ? sorted : sorted.slice(0, Math.max(limit, values?.length ?? 0));
  return (
    <div className="flex flex-col">
      {shown.map((o) => (
        <CheckRow key={o.value} label={o.label} count={o.count} checked={!!values?.includes(o.value)} onChange={(on) => onChange(toggle(values, o.value, on))} />
      ))}
      {sorted.length > shown.length || all ? (
        <button type="button" onClick={() => setAll((a) => !a)} className="mt-1 w-fit rounded-chip px-1 text-meta font-medium text-sage hover:underline">
          {all ? "Show fewer" : `Show all ${sorted.length}`}
        </button>
      ) : null}
    </div>
  );
}

/** Include, plus an "Exclude" input that opens on request (or when it has values). */
function IncludeExcludeInput({ noun, value, onChange, suggestions, labelOf }: { noun: string; value: IncludeExclude | undefined; onChange: (v: IncludeExclude) => void; suggestions?: Suggestion[]; labelOf?: (v: string) => string }) {
  const [showExclude, setShowExclude] = useState(false);
  const exclude = value?.exclude ?? [];
  return (
    <div className="flex flex-col gap-2">
      <TermInput label={`${noun} to include`} placeholder="Is any of" values={value?.include ?? []} onChange={(include) => onChange({ ...value, include })} suggestions={suggestions} labelOf={labelOf} />
      {showExclude || exclude.length ? (
        <TermInput tone="exclude" label={`${noun} to exclude`} placeholder="Is not any of" values={exclude} onChange={(ex) => onChange({ ...value, exclude: ex })} suggestions={suggestions} labelOf={labelOf} />
      ) : (
        <button type="button" onClick={() => setShowExclude(true)} className="w-fit rounded-chip px-1 text-meta font-medium text-fg-2 hover:text-fg">
          Exclude some
        </button>
      )}
    </div>
  );
}

function RangeInputs({ noun, value, onChange, minPlaceholder = "Min", maxPlaceholder = "Max" }: { noun: string; value: NumberRange | undefined; onChange: (v: NumberRange | undefined) => void; minPlaceholder?: string; maxPlaceholder?: string }) {
  const set = (k: "min" | "max", v: number | null) => {
    const next: NumberRange = { ...value, [k]: v ?? undefined };
    if (next[k] === undefined) delete next[k];
    onChange(next.min === undefined && next.max === undefined ? undefined : next);
  };
  return (
    <div className="grid grid-cols-2 gap-2">
      <NumberInput size="sm" min={0} value={value?.min ?? null} onValueChange={(v) => set("min", v)} placeholder={minPlaceholder} aria-label={`${noun}, at least`} />
      <NumberInput size="sm" min={0} value={value?.max ?? null} onValueChange={(v) => set("max", v)} placeholder={maxPlaceholder} aria-label={`${noun}, at most`} />
    </div>
  );
}

function BandPicker({ noun, bands, facet, value, onChange }: { noun: string; bands: Band[]; facet: FacetBucket[] | undefined; value: NumberRange | undefined; onChange: (v: NumberRange | undefined) => void }) {
  const counts = countsOf(facet);
  const picked = bandsInRange(value, bands);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col">
        {bands.map((b) => (
          <CheckRow
            key={b.value}
            label={b.label}
            count={facet ? (counts.get(b.value) ?? 0) : undefined}
            checked={picked.includes(b.value)}
            onChange={(on) => onChange(rangeFromBands(toggle(picked, b.value, on), bands))}
          />
        ))}
      </div>
      <p className="text-meta text-fg-2">Or a custom range</p>
      <RangeInputs noun={noun} value={value} onChange={onChange} />
    </div>
  );
}

function Section({ id, count, onClear, defaultOpen, open: shown, onOpenChange, children }: { id: SectionId; count: number; onClear: () => void; defaultOpen?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; children: ReactNode }) {
  const [own, setOwn] = useState(!!defaultOpen || count > 0);
  // A section that gains filters from elsewhere (a saved search, back, a link) opens to show them (the search screen
  // does this itself when it controls the sections).
  const [prev, setPrev] = useState(count);
  if (count !== prev) {
    setPrev(count);
    if (count > 0 && prev === 0 && shown === undefined) setOwn(true);
  }
  const open = shown ?? own;
  const setOpen = (o: boolean) => (onOpenChange ? onOpenChange(o) : setOwn(o));
  return (
    <div className="border-b border-line py-1 last:border-0">
      <Disclosure
        open={open}
        onOpenChange={setOpen}
        summary={
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-ui font-medium">{SECTION_LABEL[id]}</span>
            {count ? <CountBadge label={`${count} active`}>{count}</CountBadge> : null}
          </span>
        }
        summaryClassName="h-9 px-1"
        panelClassName="pb-3 pl-5 pr-1"
      >
        <div className="flex flex-col gap-2 pt-1">
          {children}
          {count ? (
            <button type="button" onClick={onClear} className="w-fit rounded-chip px-1 text-meta font-medium text-fg-2 hover:text-fg">
              Clear {SECTION_LABEL[id].toLowerCase()}
            </button>
          ) : null}
        </div>
      </Disclosure>
    </div>
  );
}

const Label = ({ children }: { children: ReactNode }) => <p className="text-meta font-medium text-fg-2">{children}</p>;

const DATA_AGE_PRESETS = [1, 2, 5] as const;

/** The day `years` ago today (UTC), as the filter stores it. */
function yearsAgo(years: number): string {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString().slice(0, 10);
}

export function FilterPanel({ filters, onChange, facets, inSheet = false, open, onOpenChange }: Props) {
  const counts = sectionCounts(filters);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const p = filters.person ?? {};
  const c = filters.company ?? {};
  const setPerson = (patch: Partial<PersonFilters>) => onChange(normaliseFilters({ ...filters, person: { ...p, ...patch } }));
  const setCompany = (patch: Partial<CompanyFilters>) => onChange(normaliseFilters({ ...filters, company: { ...c, ...patch } }));
  const clear = (s: SectionId) => onChange(clearSection(filters, s));
  const facet = (name: FacetName) => facets[name];
  const classCount = (v: string) => (facets.email_class ? (countsOf(facets.email_class).get(v) ?? 0) : undefined);

  return (
    <div className="flex flex-col" aria-label="Filters" role="group">
      <div className={`flex h-10 items-center gap-2 border-b border-line px-1 ${inSheet ? "justify-end" : "justify-between"}`}>
        {inSheet ? null : <h2 className="text-section-title">Filters</h2>}
        {total ? (
          <button type="button" onClick={() => onChange(clearAll(filters))} className="rounded-chip px-1 text-meta font-medium text-fg-2 hover:text-fg">
            Clear all ({total})
          </button>
        ) : null}
      </div>

      <Section id="titles" open={open?.has("titles")} onOpenChange={onOpenChange && ((o) => onOpenChange("titles", o))} count={counts.titles} onClear={() => clear("titles")} defaultOpen>
        <IncludeExcludeInput noun="Job titles" value={p.titles} onChange={(titles) => setPerson({ titles })} suggestions={COMMON_TITLES.map((t) => ({ value: t, label: t }))} />
      </Section>

      <Section id="seniority" open={open?.has("seniority")} onOpenChange={onOpenChange && ((o) => onOpenChange("seniority", o))} count={counts.seniority} onClear={() => clear("seniority")} defaultOpen>
        <CheckList options={withFacet(SENIORITIES, facet("seniority"), seniorityLabel)} values={p.seniority} onChange={(seniority) => setPerson({ seniority })} />
      </Section>

      <Section id="department" open={open?.has("department")} onOpenChange={onOpenChange && ((o) => onOpenChange("department", o))} count={counts.department} onClear={() => clear("department")}>
        <CheckList options={withFacet(DEPARTMENTS, facet("department"), departmentLabel)} values={p.department} onChange={(department) => setPerson({ department })} />
      </Section>

      <Section id="role_time" open={open?.has("role_time")} onOpenChange={onOpenChange && ((o) => onOpenChange("role_time", o))} count={counts.role_time} onClear={() => clear("role_time")}>
        <TimeInRolePicker
          value={p.timeInRole}
          onChange={(timeInRole) => setPerson({ timeInRole })}
          counts={facets.time_in_role ? Object.fromEntries(facets.time_in_role.map((b) => [b.value, b.count])) : undefined}
        />
      </Section>

      <Section id="location" open={open?.has("location")} onOpenChange={onOpenChange && ((o) => onOpenChange("location", o))} count={counts.location} onClear={() => clear("location")}>
        <Label>Country</Label>
        <TermInput
          label="Countries"
          placeholder="Any country"
          freeText={false}
          values={p.countries ?? []}
          onChange={(countries) => setPerson({ countries })}
          labelOf={countryLabel}
          suggestions={suggestionsFrom(facet("country"), countryLabel, COUNTRY_CODES)}
        />
        <Label>State or region</Label>
        <TermInput label="States or regions" placeholder="Any state" values={p.states ?? []} onChange={(states) => setPerson({ states })} suggestions={suggestionsFrom(facet("state"))} />
        <Label>City</Label>
        <TermInput label="Cities" placeholder="Any city" values={p.cities ?? []} onChange={(cities) => setPerson({ cities })} />
      </Section>

      <Section id="distance" open={open?.has("distance")} onOpenChange={onOpenChange && ((o) => onOpenChange("distance", o))} count={counts.distance} onClear={() => clear("distance")}>
        <DistancePicker value={p.near} onChange={(near) => setPerson({ near })} />
      </Section>

      <Section id="company" open={open?.has("company")} onOpenChange={onOpenChange && ((o) => onOpenChange("company", o))} count={counts.company} onClear={() => clear("company")}>
        <Label>Company name</Label>
        <IncludeExcludeInput noun="Company names" value={c.names} onChange={(names) => setCompany({ names })} />
        <Label>Website</Label>
        <IncludeExcludeInput noun="Company websites" value={c.domains} onChange={(domains) => setCompany({ domains })} />
      </Section>

      <Section id="industry" open={open?.has("industry")} onOpenChange={onOpenChange && ((o) => onOpenChange("industry", o))} count={counts.industry} onClear={() => clear("industry")}>
        {(facet("industry")?.length ?? 0) > 0 && !(c.industries?.include?.length || c.industries?.exclude?.length) ? (
          <CheckList
            limit={5}
            options={(facet("industry") ?? []).slice(0, 12).map((b) => ({ value: b.value, label: humanise(b.value), count: b.count }))}
            values={c.industries?.include}
            onChange={(include) => setCompany({ industries: { ...c.industries, include } })}
          />
        ) : null}
        <IncludeExcludeInput noun="Industries" value={c.industries} onChange={(industries) => setCompany({ industries })} suggestions={suggestionsFrom(facet("industry"), humanise)} labelOf={humanise} />
      </Section>

      <Section id="employees" open={open?.has("employees")} onOpenChange={onOpenChange && ((o) => onOpenChange("employees", o))} count={counts.employees} onClear={() => clear("employees")}>
        <BandPicker noun="Employees" bands={EMPLOYEE_BANDS} facet={facet("employees_band")} value={c.employees} onChange={(employees) => setCompany({ employees })} />
        {/* Most companies have no stated size: the people the Directory has there is a lower bound, filtered on its own. */}
        <Label>People seen at the company</Label>
        <p className="text-meta text-fg-2">How many people the Directory has there. The company may have more.</p>
        <BandPicker noun="People seen" bands={EMPLOYEE_BANDS} facet={undefined} value={c.peopleSeen} onChange={(peopleSeen) => setCompany({ peopleSeen })} />
      </Section>

      <Section id="revenue" open={open?.has("revenue")} onOpenChange={onOpenChange && ((o) => onOpenChange("revenue", o))} count={counts.revenue} onClear={() => clear("revenue")}>
        <BandPicker noun="Revenue in dollars" bands={REVENUE_BANDS} facet={facet("revenue_band")} value={c.revenue} onChange={(revenue) => setCompany({ revenue })} />
      </Section>

      <Section id="technologies" open={open?.has("technologies")} onOpenChange={onOpenChange && ((o) => onOpenChange("technologies", o))} count={counts.technologies} onClear={() => clear("technologies")}>
        <TermInput label="Technologies" placeholder="Uses any of" values={c.technologies ?? []} onChange={(technologies) => setCompany({ technologies })} suggestions={suggestionsFrom(facet("technologies"))} />
      </Section>

      <Section id="founded" open={open?.has("founded")} onOpenChange={onOpenChange && ((o) => onOpenChange("founded", o))} count={counts.founded} onClear={() => clear("founded")}>
        <RangeInputs noun="Founded" value={c.founded} onChange={(founded) => setCompany({ founded })} minPlaceholder="From year" maxPlaceholder="To year" />
      </Section>

      {/* Ways to reach them: each one ticked must be there (all of them, not any). */}
      <Section id="reach" open={open?.has("reach")} onOpenChange={onOpenChange && ((o) => onOpenChange("reach", o))} count={counts.reach} onClear={() => clear("reach")}>
        <div className="flex flex-col" role="group" aria-label="Can reach by">
          <CheckRow label="Has email" checked={p.hasEmail === true} onChange={(on) => setPerson({ hasEmail: on || undefined })} />
          <CheckRow label="Has phone" checked={p.hasPhone === true} onChange={(on) => setPerson({ hasPhone: on || undefined })} />
          <CheckRow label="Has LinkedIn" checked={p.hasLinkedin === true} onChange={(on) => setPerson({ hasLinkedin: on || undefined })} />
        </div>
        {[p.hasEmail, p.hasPhone, p.hasLinkedin].filter(Boolean).length > 1 ? <p className="text-meta text-fg-2">Only people with all of these.</p> : null}
      </Section>

      <Section id="contact" open={open?.has("contact")} onOpenChange={onOpenChange && ((o) => onOpenChange("contact", o))} count={counts.contact} onClear={() => clear("contact")}>
        <div className="flex flex-col">
          <CheckRow
            label="Has work email"
            count={classCount("work")}
            checked={p.hasWorkEmail === true}
            onChange={(on) => setPerson({ hasWorkEmail: on || undefined, ...(on ? { personalEmailOnly: undefined } : {}) })}
          />
          <CheckRow
            label="Personal email only"
            count={classCount("personal")}
            checked={p.personalEmailOnly === true}
            onChange={(on) => setPerson({ personalEmailOnly: on || undefined, ...(on ? { hasWorkEmail: undefined } : {}) })}
          />
        </div>
        {p.personalEmailOnly ? <p className="text-meta text-amber">Outreach to personal emails is limited in the UK, EU and Canada.</p> : null}
        {/* The Mac app's AI clean-up hides junk and team-inbox rows unless asked. */}
        {CLIMBOS_LOCAL ? <CheckRow label="Show flagged rows" checked={p.showFlagged === true} onChange={(on) => setPerson({ showFlagged: on || undefined })} /> : null}
        <Label>Email status</Label>
        <CheckList options={withFacet(EMAIL_STATUSES, facet("email_status"), emailStatusLabel)} values={p.emailStatus} onChange={(emailStatus) => setPerson({ emailStatus })} />
      </Section>

      {/* How old the data is: a dataset's "Data as of" date (Admin › Directory), else its import day. Mac app only. */}
      {CLIMBOS_LOCAL ? (
        <Section id="data_age" open={open?.has("data_age")} onOpenChange={onOpenChange && ((o) => onOpenChange("data_age", o))} count={counts.data_age} onClear={() => clear("data_age")}>
          <Label>Data newer than</Label>
          <div className="flex flex-col" role="group" aria-label="Data newer than">
            {DATA_AGE_PRESETS.map((y) => {
              const day = yearsAgo(y);
              return <CheckRow key={y} label={`${y} ${y === 1 ? "year" : "years"}`} checked={p.dataNewerThan === day} onChange={(on) => setPerson({ dataNewerThan: on ? day : undefined })} />;
            })}
          </div>
          <p className="text-meta text-fg-2">Or from a day</p>
          <DatePicker aria-label="Data newer than" size="sm" value={p.dataNewerThan ?? ""} max={new Date().toISOString().slice(0, 10)} placeholder="Any age" onValueChange={(v) => setPerson({ dataNewerThan: v || undefined })} />
          <p className="text-meta text-fg-2">Uses each dataset&apos;s date of the data, or its import day.</p>
        </Section>
      ) : null}
    </div>
  );
}
