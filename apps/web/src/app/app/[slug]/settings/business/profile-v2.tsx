"use client";

// Settings › Business profile: the structured profile every suggestion reads
// (who buys, what you solve, buying triggers, exclusions), each field saving
// itself; the AI suggestions from the team's website with their sources; and
// the background re-rank's progress after a change.

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, useTransition } from "react";
import {
  BUYER_MODELS,
  BUYER_MODEL_LABEL,
  EMPLOYEE_BANDS,
  FIELD_LABEL,
  REVENUE_BANDS,
  TRIGGER_LABEL,
  suggestionLabel,
  type BusinessProfileV2,
  type ProfileField,
  type Trigger,
} from "@climbos/leads/business-profile";
import { SIGNAL_KINDS, type SignalKind } from "@climbos/leads/intent";
import { acceptAllSuggestions, decideSuggestion, latestProfileRerank, requestProfileSuggestions, saveProfileField } from "@/app/business-profile-actions";
import { AutoFieldFrame, AutoText, useAutosave } from "@/components/autosave";
import { JobProgressPanel, PendingProgress } from "@/components/progress";
import { Button, Card, Switch, inputClass, textareaClass, toast } from "@/components/ui";
import { JOB_STAGES } from "@/lib/job-stages";
import { useJobRequest } from "@/lib/use-job-request";
import type { SaveResult } from "@/lib/autosave";

const SAVED_EVENT = "climbos:profile-saved";

/** Saves a field and tells the re-rank status a change went in. */
function saver(slug: string, field: ProfileField) {
  return async (value: string): Promise<SaveResult> => {
    const r = await saveProfileField(slug, field, value);
    if (r.ok) window.dispatchEvent(new Event(SAVED_EVENT));
    return r;
  };
}

function Section({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <Card className="grid gap-4 p-5 sm:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-0.5 sm:col-span-2">
        <h2 className="text-ui font-medium">{title}</h2>
        <p className="truncate text-xs text-fg-2">{subtitle}</p>
      </div>
      {children}
    </Card>
  );
}

/** A set of toggles (pills: several can be on), saved as a list. */
function ChipField<T extends string>({ label, hint, options, initial, save, disabled }: { label: string; hint?: string; options: readonly { value: T; label: string }[]; initial: T[]; save: (v: string) => Promise<SaveResult>; disabled: boolean }) {
  const id = useId();
  const [value, setValue] = useState<T[]>(initial);
  // An accepted suggestion (or the assistant) changes the stored list: show it (docs/action-results.md).
  const auto = useAutosave({ initial: JSON.stringify(initial), save, onExternalChange: (v) => setValue(JSON.parse(v) as T[]) });
  const toggle = (v: T) => {
    const next = value.includes(v) ? value.filter((x) => x !== v) : [...value, v];
    const ordered = options.map((o) => o.value).filter((x) => next.includes(x));
    setValue(ordered);
    void auto.commit(JSON.stringify(ordered));
  };
  return (
    <AutoFieldFrame label={label} htmlFor={id} hint={hint} state={auto.state} onRetry={() => void auto.retry()}>
      <div id={id} role="group" aria-label={label} className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const on = value.includes(o.value);
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              disabled={disabled}
              onClick={() => toggle(o.value)}
              className={`rounded-chip border px-2.5 py-1 text-meta transition-colors duration-(--dur-press) disabled:opacity-60 ${on ? "border-leaf bg-lime-soft text-fg" : "border-line bg-surface text-fg-2 [@media(hover:hover)]:hover:border-line-3"}`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </AutoFieldFrame>
  );
}

/** Buying triggers: the signal kinds that suggest a need, each optionally narrowed by words. */
function TriggersField({ slug, initial, disabled }: { slug: string; initial: Trigger[]; disabled: boolean }) {
  const [triggers, setTriggers] = useState<Trigger[]>(initial);
  const save = saver(slug, "triggers");
  const auto = useAutosave({ initial: JSON.stringify(initial), save, onExternalChange: (v) => setTriggers(JSON.parse(v) as Trigger[]) });
  const id = useId();
  const commit = (next: Trigger[]) => {
    const ordered = SIGNAL_KINDS.filter((k) => next.some((t) => t.kind === k)).map((k) => next.find((t) => t.kind === k)!);
    setTriggers(ordered);
    void auto.commit(JSON.stringify(ordered));
  };
  const kinds = SIGNAL_KINDS.filter((k) => k !== "engagement");
  return (
    <div className="flex flex-col gap-3 sm:col-span-2">
      <AutoFieldFrame label="Signals that suggest a need" htmlFor={id} hint="Chosen kinds weigh more in signal relevance; others count three quarters." state={auto.state} onRetry={() => void auto.retry()}>
        <div id={id} role="group" aria-label="Buying triggers" className="flex flex-wrap gap-1.5">
          {kinds.map((k) => {
            const on = triggers.some((t) => t.kind === k);
            return (
              <button
                key={k}
                type="button"
                aria-pressed={on}
                disabled={disabled}
                onClick={() => commit(on ? triggers.filter((t) => t.kind !== k) : [...triggers, { kind: k as SignalKind, words: [] }])}
                className={`rounded-chip border px-2.5 py-1 text-meta transition-colors duration-(--dur-press) disabled:opacity-60 ${on ? "border-leaf bg-lime-soft text-fg" : "border-line bg-surface text-fg-2 [@media(hover:hover)]:hover:border-line-3"}`}
              >
                {TRIGGER_LABEL[k]}
              </button>
            );
          })}
        </div>
      </AutoFieldFrame>
      {triggers.map((t) => (
        <TriggerWords key={`${t.kind}:${t.words.join(",")}`} trigger={t} disabled={disabled} onChange={(words) => commit(triggers.map((x) => (x.kind === t.kind ? { ...x, words } : x)))} />
      ))}
    </div>
  );
}

function TriggerWords({ trigger, onChange, disabled }: { trigger: Trigger; onChange: (words: string[]) => void; disabled: boolean }) {
  const id = useId();
  const [text, setText] = useState(trigger.words.join(", "));
  return (
    <label htmlFor={id} className="grid gap-1 sm:grid-cols-[180px_1fr] sm:items-center">
      <span className="text-meta text-fg-2">{TRIGGER_LABEL[trigger.kind]}: only when it mentions</span>
      <input
        id={id}
        value={text}
        disabled={disabled}
        placeholder="Any (or words, comma separated)"
        className={inputClass}
        maxLength={300}
        onChange={(e) => setText(e.target.value)}
        onBlur={() =>
          onChange(
            text
              .split(",")
              .map((w) => w.trim())
              .filter(Boolean)
              .slice(0, 12),
          )
        }
      />
    </label>
  );
}

/** "Buyers only" for opportunities: a switch, saved at once. */
function BuyerFitSwitch({ slug, initial, disabled }: { slug: string; initial: boolean; disabled: boolean }) {
  const [on, setOn] = useState(initial);
  const auto = useAutosave({ initial: String(initial), save: saver(slug, "requireBuyerFit"), onExternalChange: (v) => setOn(v === "true") });
  const id = useId();
  return (
    <AutoFieldFrame label={FIELD_LABEL.requireBuyerFit} htmlFor={id} hint="On by default. Off: any company in your buyers' industries can get one, wherever it is and whatever its size." state={auto.state} onRetry={() => void auto.retry()}>
      <Switch
        aria-label={FIELD_LABEL.requireBuyerFit}
        checked={on}
        disabled={disabled}
        onCheckedChange={(v: boolean) => {
          setOn(v);
          void auto.commit(String(v));
        }}
      />
    </AutoFieldFrame>
  );
}

const list = (v: string[]) => v.join(", ");
const lines = (v: string[]) => v.join("\n");

export function ProfileV2Editor({ slug, profile, readOnly }: { slug: string; profile: BusinessProfileV2; readOnly: boolean }) {
  const text = (field: ProfileField, label: string, initial: string, props: Omit<Partial<Parameters<typeof AutoText>[0]>, "label" | "initial" | "save"> = {}) => (
    <AutoText label={label} initial={initial} save={saver(slug, field)} disabled={readOnly} maxLength={1200} {...props} />
  );
  const icp = profile.icp;
  const ex = profile.exclusions;
  return (
    <div className="flex max-w-2xl flex-col gap-4" data-testid="profile-v2">
      <Section title="What you do" subtitle="How climbOS describes your business when it explains a suggestion.">
        <div className="sm:col-span-2">{text("oneLiner", FIELD_LABEL.oneLiner, profile.oneLiner, { maxLength: 300, placeholder: "Route planning software for regional fleets" })}</div>
        <div className="sm:col-span-2">{text("description", FIELD_LABEL.description, profile.description, { multiline: true, rows: 4, maxLength: 4000 })}</div>
        <div className="sm:col-span-2">{text("keywords", FIELD_LABEL.keywords, list(profile.keywords), { hint: "Words for what you sell, comma separated. Tenders, posts and news are matched on them." })}</div>
      </Section>
      <Section title="Who buys" subtitle="Drives the fit score, Leads › Find's defaults and which companies are suggested.">
        <div className="sm:col-span-2">{text("icp.industries", FIELD_LABEL["icp.industries"], list(icp.industries), { hint: "Comma separated, in your words: logistics, freight forwarders." })}</div>
        <div className="sm:col-span-2">
          <ChipField label={FIELD_LABEL["icp.sizes"]} hint="Staff. Pick every size that fits." options={EMPLOYEE_BANDS.map((b) => ({ value: b.id, label: b.label }))} initial={icp.sizes} save={saver(slug, "icp.sizes")} disabled={readOnly} />
        </div>
        <div className="sm:col-span-2">
          <ChipField label={FIELD_LABEL["icp.revenue"]} options={REVENUE_BANDS.map((b) => ({ value: b.id, label: b.label }))} initial={icp.revenue} save={saver(slug, "icp.revenue")} disabled={readOnly} />
        </div>
        {text("icp.countries", FIELD_LABEL["icp.countries"], list(icp.countries), { hint: "Comma separated: Canada, UK." })}
        {text("icp.regions", FIELD_LABEL["icp.regions"], list(icp.regions), { hint: "Regions or cities, comma separated." })}
        <div className="sm:col-span-2">
          <ChipField label={FIELD_LABEL["icp.models"]} options={BUYER_MODELS.map((m) => ({ value: m, label: BUYER_MODEL_LABEL[m] }))} initial={icp.models} save={saver(slug, "icp.models")} disabled={readOnly} />
        </div>
        <div className="sm:col-span-2">
          {text("icp.roles", FIELD_LABEL["icp.roles"], lines(icp.roles.map((r) => r.title)), { multiline: true, rows: 3, hint: "One title per line; climbOS reads the seniority and department from each." })}
        </div>
        {text("icp.techUses", FIELD_LABEL["icp.techUses"], list(icp.techUses), { hint: "A fit when their site shows it: Shopify, HubSpot." })}
        {text("icp.techLacks", FIELD_LABEL["icp.techLacks"], list(icp.techLacks), { hint: "A need when their site doesn't: analytics, live chat." })}
        <div className="sm:col-span-2">
          <BuyerFitSwitch slug={slug} initial={profile.requireBuyerFit} disabled={readOnly} />
        </div>
      </Section>
      <Section title="What you solve" subtitle="Pains in your customers' words; signals and tenders that name them rank first.">
        <div className="sm:col-span-2">{text("pains", FIELD_LABEL.pains, lines(profile.pains), { multiline: true, rows: 4, hint: "One per line: spreadsheets for routes, missed deliveries." })}</div>
      </Section>
      <Section title="Buying triggers" subtitle="Which signals suggest a company needs you now.">
        <TriggersField slug={slug} initial={profile.triggers} disabled={readOnly} />
      </Section>
      <Section title="Competitors and never suggest" subtitle="Exclusions are never suggested anywhere: leads, signals, opportunities or alerts.">
        <div className="sm:col-span-2">{text("competitors", FIELD_LABEL.competitors, list(profile.competitors), { hint: "Names or sites, comma separated." })}</div>
        {text("exclusions.industries", "Industries to leave out", list(ex.industries), { hint: "Comma separated: casinos, tobacco." })}
        {text("exclusions.companies", "Companies to leave out", list(ex.companies), { hint: "Names or sites: current customers, partners." })}
        {text("exclusions.regions", "Regions to leave out", list(ex.regions), { hint: "Comma separated: Quebec." })}
        <div className="sm:col-span-2">
          <ChipField label="Sizes to leave out" options={EMPLOYEE_BANDS.map((b) => ({ value: b.id, label: b.label }))} initial={ex.sizes} save={saver(slug, "exclusions.sizes")} disabled={readOnly} />
        </div>
      </Section>
      <Section title="Markets and languages" subtitle="Where you sell and the languages you sell in.">
        {text("markets", FIELD_LABEL.markets, list(profile.markets), { hint: "Comma separated: North America, DACH." })}
        {text("languages", FIELD_LABEL.languages, list(profile.languages), { hint: "Comma separated: en, fr." })}
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

export type SuggestionRow = { id: string; field: string; value: unknown; source_url: string; source_snippet: string; method: string; confidence: number };

const METHOD_LABEL: Record<string, string> = { rules: "Read by rules", gliner: "Local AI", e5: "Local AI", qwen: "Local AI", cloud: "Cloud AI", extractor: "Local AI" };

function sourceLabel(url: string): string {
  if (url === "pasted") return "Text you pasted";
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url;
  }
}

function SuggestionItem({ slug, s, disabled }: { slug: string; s: SuggestionRow; disabled: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const label = suggestionLabel({ field: s.field as ProfileField, value: s.value });
  const [draft, setDraft] = useState(label.value);
  const [pending, start] = useTransition();
  const decide = (action: "accept" | "edit" | "dismiss") =>
    start(async () => {
      const r = await decideSuggestion(slug, s.id, action, action === "edit" ? draft : undefined);
      if (r.ok) {
        window.dispatchEvent(new Event(SAVED_EVENT));
        router.refresh();
      } else toast(r.error, { tone: "error" });
    });
  return (
    <li className="flex flex-col gap-2 border-t border-line py-3 first:border-t-0" data-testid="suggestion">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
        <p className="min-w-0 text-ui">
          <span className="text-fg-2">{label.field}: </span>
          <span className="font-medium">{label.value}</span>
        </p>
        <span className="text-meta text-fg-3">{METHOD_LABEL[s.method] ?? "AI"}</span>
      </div>
      <blockquote className="min-w-0 border-l-2 border-line-3 pl-2 text-meta text-fg-2">
        <span className="line-clamp-2">“{s.source_snippet}”</span>
        <span className="text-fg-3">
          {" "}
          · {s.source_url === "pasted" ? sourceLabel(s.source_url) : <a href={s.source_url} target="_blank" rel="noreferrer noopener" className="underline underline-offset-2">{sourceLabel(s.source_url)}</a>}
        </span>
      </blockquote>
      {editing ? (
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label={`Edit ${label.field}`} value={draft} onChange={(e) => setDraft(e.target.value)} className={`${inputClass} min-w-0 flex-1`} maxLength={400} />
          <Button type="button" size="sm" onClick={() => decide("edit")} disabled={pending || !draft.trim()}>
            Save
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={pending}>
            Cancel
          </Button>
        </div>
      ) : disabled ? null : (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={() => decide("accept")} disabled={pending}>
            Accept
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setEditing(true)} disabled={pending}>
            Edit
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => decide("dismiss")} disabled={pending}>
            Dismiss
          </Button>
        </div>
      )}
    </li>
  );
}

export function ProfileSuggestions({ slug, suggestions, hasWebsite, readOnly, runningId }: { slug: string; suggestions: SuggestionRow[]; hasWebsite: boolean; readOnly: boolean; runningId: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pasted, setPasted] = useState("");
  const [requestId, setRequestId] = useState<string | null>(runningId);
  const [starting, start] = useTransition();
  const [accepting, startAccept] = useTransition();
  const job = useJobRequest(requestId);
  const done = job.state === "done";
  useEffect(() => {
    if (done) router.refresh();
  }, [done, router]);
  const run = () =>
    start(async () => {
      const r = await requestProfileSuggestions(slug, pasted);
      if ("error" in r) toast(r.error, { tone: "error" });
      else {
        setRequestId(r.requestId);
        setOpen(false);
      }
    });
  const acceptEvery = () =>
    startAccept(async () => {
      const r = await acceptAllSuggestions(slug);
      if ("error" in r) toast(r.error, { tone: "error" });
      else {
        window.dispatchEvent(new Event(SAVED_EVENT));
        toast(r.skipped ? `Accepted ${r.applied}; ${r.skipped} left for you (texts you wrote yourself).` : `Accepted ${r.applied}.`);
        router.refresh();
      }
    });
  return (
    <section aria-labelledby="suggestions-title" className="flex max-w-2xl flex-col gap-3" data-testid="profile-suggestions">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id="suggestions-title" className="text-ui font-medium">
            Suggestions from your website
          </h2>
          <p className="truncate text-xs text-fg-2">AI reads your site and what you paste; nothing changes until you accept.</p>
        </div>
        {readOnly ? null : (
          <div className="flex flex-wrap gap-2">
            {suggestions.length ? (
              <Button type="button" size="sm" variant="secondary" onClick={acceptEvery} disabled={accepting}>
                {accepting ? "Accepting…" : "Accept all"}
              </Button>
            ) : null}
            <Button type="button" size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open} disabled={job.state === "waiting"}>
              {suggestions.length ? "Suggest again" : "Suggest from my website"}
            </Button>
          </div>
        )}
      </div>
      {open ? (
        <Card className="flex flex-col gap-2 p-4">
          <label htmlFor="profile-paste" className="text-ui font-medium">
            Anything else to read (optional)
          </label>
          <textarea id="profile-paste" value={pasted} onChange={(e) => setPasted(e.target.value)} rows={4} maxLength={7000} className={textareaClass} placeholder="Paste a pitch deck's text, an About page or notes." />
          <p className="text-xs text-fg-2">{hasWebsite ? "climbOS reads your website's home page and up to five pages about what you do, politely." : "Add your website above to have it read too."}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" onClick={run} disabled={starting || (!hasWebsite && !pasted.trim())}>
              {starting ? "Starting…" : "Read and suggest"}
            </Button>
          </div>
        </Card>
      ) : null}
      <PendingProgress pending={starting || accepting} stages={[accepting ? "Accepting suggestions" : "Starting"]} expectedMs={1500} />
      {requestId && job.state !== "idle" && job.state !== "done" ? <JobProgressPanel job={job} title="Reading your website" stages={JOB_STAGES.profile_suggest} compact /> : null}
      {suggestions.length ? (
        <Card className="px-4 py-1">
          <ul>{suggestions.map((s) => <SuggestionItem key={s.id} slug={slug} s={s} disabled={readOnly} />)}</ul>
        </Card>
      ) : job.state === "waiting" ? null : (
        <Card className="flex flex-col gap-1 p-5">
          <p className="text-ui font-medium">No suggestions waiting</p>
          <p className="text-meta text-fg-2">{readOnly ? "Nothing to review." : "climbOS can read your website and suggest each field, with where it found it."}</p>
        </Card>
      )}
    </section>
  );
}

/** "Re-ranking your suggestions": the background job after a change, with its bar, step and what is slow. */
export function RerankStatus({ slug, initialId }: { slug: string; initialId: string | null }) {
  const [id, setId] = useState<string | null>(initialId);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const look = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void latestProfileRerank(slug).then((x) => x && setId(x)), 600);
  }, [slug]);
  useEffect(() => {
    window.addEventListener(SAVED_EVENT, look);
    return () => {
      window.removeEventListener(SAVED_EVENT, look);
      clearTimeout(timer.current);
    };
  }, [look]);
  const job = useJobRequest(id);
  if (!id || job.state === "idle") return null;
  return (
    <div className="max-w-2xl" data-testid="rerank-status">
      <JobProgressPanel job={job} title="Re-ranking your suggestions" stages={JOB_STAGES.profile_rerank} compact />
    </div>
  );
}
