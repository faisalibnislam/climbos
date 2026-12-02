"use client";

// The technology filters in Leads › Companies › Filters: uses any of, uses all
// of, doesn't use (named technologies, picked from the ones the workspace's
// companies use), missing on their site (analytics, CRM, consent…; only
// companies whose site climbOS read count) and outdated versions. Each posts
// through a hidden input as a comma-separated list, as the address and saved
// searches keep it (lib/leads-filters.ts).

import { useEffect, useMemo, useState } from "react";
import { TECH_GAPS, TECH_GAP_LABEL, type TechGap } from "@climbos/leads/intel";
import { techNames, type TechName } from "@/app/tech-actions";
import { PendingProgress } from "@/components/progress";
import { Combobox, Select } from "@/components/ui";
import { Tooltip } from "@/components/ui/tooltip";
import { IconX } from "@/components/icons";
import { techList } from "@/lib/leads-filters";

const n = (x: number) => x.toLocaleString("en-GB");

function TechPicker({ name, label, hint, initial, options, loading }: { name: string; label: string; hint: string; initial: string; options: TechName[]; loading: boolean }) {
  const [chosen, setChosen] = useState<string[]>(() => techList(initial));
  const choices = useMemo(
    () => options.filter((o) => !chosen.some((c) => c.toLowerCase() === o.name.toLowerCase())).map((o) => ({ value: o.name, label: o.name, hint: `${n(o.companies)} ${o.companies === 1 ? "company" : "companies"}` })),
    [options, chosen],
  );
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-ui">{label}</span>
      <input type="hidden" name={name} value={chosen.join(",")} />
      {chosen.length ? (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
          {chosen.map((c) => (
            <span key={c} className="inline-flex h-7 items-center gap-1 rounded-chip bg-hover pl-2 pr-1 text-meta">
              {c}
              <Tooltip content={`Remove ${c}`}>
                <button type="button" className="grid size-5 place-items-center rounded-chip text-fg-3 hover:bg-line hover:text-fg" aria-label={`Remove ${c}`} onClick={() => setChosen(chosen.filter((x) => x !== c))}>
                  <IconX className="size-3" />
                </button>
              </Tooltip>
            </span>
          ))}
        </div>
      ) : null}
      <Combobox
        aria-label={`${label}: add a technology`}
        placeholder={loading ? "Loading technologies…" : options.length ? "Add a technology…" : "No technologies found yet"}
        emptyText="None of your companies use that yet."
        size="sm"
        disabled={chosen.length >= 20 || (!loading && !options.length)}
        options={choices}
        value=""
        onValueChange={(v) => {
          if (v) setChosen([...chosen, v]);
        }}
      />
      <span className="text-meta text-fg-2">{hint}</span>
    </div>
  );
}

function GapChips({ initial }: { initial: string }) {
  const [chosen, setChosen] = useState<TechGap[]>(() => techList(initial).filter((g): g is TechGap => (TECH_GAPS as readonly string[]).includes(g)));
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-ui">Missing on their site</span>
      <input type="hidden" name="tech_missing" value={chosen.join(",")} />
      <div role="group" aria-label="Missing on their site" className="flex flex-wrap gap-1.5">
        {TECH_GAPS.map((g) => {
          const on = chosen.includes(g);
          return (
            <button
              key={g}
              type="button"
              aria-pressed={on}
              onClick={() => setChosen(on ? chosen.filter((x) => x !== g) : [...chosen, g])}
              className={`h-7 rounded-chip px-2 text-meta ring-1 transition-colors ${on ? "bg-lime-soft font-medium text-sage ring-sage/40" : "text-fg-2 ring-line hover:bg-hover"}`}
            >
              {TECH_GAP_LABEL[g]}
            </button>
          );
        })}
      </div>
      <span className="text-meta text-fg-2">Only companies whose site climbOS has read: a site not read yet isn&apos;t missing anything.</span>
    </div>
  );
}

export function TechFilterFields({ slug, initial }: { slug: string; initial: Partial<Record<"tech_any" | "tech_all" | "tech_none" | "tech_missing" | "tech_outdated", string>> }) {
  const [names, setNames] = useState<TechName[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Loaded when the filters open, not with the page, so the list of companies never waits for it.
  useEffect(() => {
    let live = true;
    void techNames(slug).then((r) => {
      if (!live) return;
      if ("error" in r) setError(r.error);
      else setNames(r.names);
      setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [slug]);
  return (
    <fieldset className="flex flex-col gap-3 border-t border-line pt-3 sm:col-span-2">
      <legend className="sr-only">Technology</legend>
      <p className="text-ui font-medium">Technology</p>
      {loading ? <PendingProgress pending stages={["Loading the technologies your companies use"]} expectedMs={1_500} /> : null}
      {error ? <p className="text-meta text-red">{error}</p> : null}
      <TechPicker name="tech_any" label="Uses any of" hint="Companies using at least one of these now." initial={initial.tech_any ?? ""} options={names} loading={loading} />
      <TechPicker name="tech_all" label="Uses all of" hint="Companies using every one of these." initial={initial.tech_all ?? ""} options={names} loading={loading} />
      <TechPicker name="tech_none" label="Doesn't use" hint="Only companies whose site climbOS has read." initial={initial.tech_none ?? ""} options={names} loading={loading} />
      <GapChips initial={initial.tech_missing ?? ""} />
      <label className="flex flex-col gap-1.5">
        <span className="text-ui">Versions</span>
        <Select
          name="tech_outdated"
          defaultValue={initial.tech_outdated ?? ""}
          options={[
            { value: "", label: "Any versions" },
            { value: "any", label: "Something outdated or past end of life" },
            { value: "eol", label: "Something past its end of life" },
          ]}
        />
        <span className="text-meta text-fg-2">Versions climbOS read on their pages with confidence, against a dated table of releases.</span>
      </label>
    </fieldset>
  );
}
