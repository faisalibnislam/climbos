"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Card, Checkbox, ErrorText, NumberInput, Segmented, Switch, useConfirm } from "@/components/ui";
import { PendingProgress } from "@/components/progress";
import { createClient } from "@/lib/supabase/client";
import { LiveDirectoryJob } from "./live-job";

// The Mac app only (NEXT_PUBLIC_CLIMBOS_LOCAL): Admin › Directory › AI clean-up,
// answered by the engine (apps/mac/src/engine/directory/ai-clean/rpc.ts).
// After each import, local models improve what the import's rules couldn't:
// sure fixes apply on their own, unsure ones wait in the review list here.
// Every action is an RPC the engine answers, so the page works the same in the
// web build and the desktop bundle (no server action, nothing to twin). Each
// change queues one background job that updates searches; its bar shows here.

import { AI_CLEAN_STAGES } from "./ai-clean-stages";
export { AI_CLEAN_STAGES };

type Field = "title" | "company" | "industry" | "place" | "junk";
type Counts = { auto: number; accepted: number; review: number; rejected: number; undone: number; unsure: number; rows_fixed: number };
type Run = { found: number; cached: number; auto: number; review: number; rows_auto: number };
export type AiCleanStatus = {
  switches: Record<Field | "qwen", boolean>;
  models: { embed: boolean; entities: boolean; llm: boolean } | null;
  fields: Record<Exclude<Field, "junk">, Counts>;
  junk: Counts & { flagged_rows: number };
  datasets: { id: string; name: string; status: string; job_id: string | null; job_status: string | null; progress: { fields?: Partial<Record<Field, Run>>; detail?: string } | null; finished_at: string | null; error: string | null }[];
  jobs: { id: string; dataset_id: string | null; status: string; progress: Record<string, unknown>; payload: { mode?: string; move?: boolean } }[];
};
export type ReviewItem = { key: string; value: string; suggestion: Record<string, unknown> | null; confidence: number; cleaned_by: string; model: string; reason: string | null; rows: number; examples: string[] };

const FIELDS: { value: Field; label: string; one: string }[] = [
  { value: "title", label: "Job titles", one: "Seniority, department and region from job titles" },
  { value: "company", label: "Company names", one: "Ways one company is written, grouped by domain or place" },
  { value: "industry", label: "Industries", one: "Free text matched to the climbOS industry list" },
  { value: "place", label: "Places", one: "Messy addresses read as city, region and country" },
  { value: "junk", label: "Junk rows", one: "Test data, placeholder names and team inboxes, hidden from searches" },
];
const METHOD: Record<string, string> = { rule: "Rules", e5: "e5", gliner: "GLiNER", qwen: "Qwen", none: "–" };
const DEPT: Record<string, string> = {
  executive: "Executive", sales: "Sales", marketing: "Marketing", engineering: "Engineering", product: "Product", design: "Design", operations: "Operations",
  finance: "Finance", human_resources: "People and HR", information_technology: "IT", customer_success: "Customer success", legal: "Legal", education: "Education",
  medical: "Medical and health", other: "Other",
};
const LEVEL: Record<string, string> = {
  owner: "Owner", founder: "Founder", c_suite: "C-suite", partner: "Partner", vp: "Vice president", head: "Head", director: "Director", manager: "Manager",
  senior: "Senior", staff: "Individual contributor", entry: "Entry level", intern: "Intern",
};

async function engine<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await createClient().rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

const n = (v: number) => v.toLocaleString("en-GB");
const pct = (c: number) => `${Math.round(c * 100)}%`;

/** What a suggestion says, in words. */
export function describeSuggestion(field: Field, s: Record<string, unknown> | null): string {
  if (!s) return "Nothing";
  if (field === "title") return [s.department ? DEPT[String(s.department)] ?? s.department : null, s.seniority ? LEVEL[String(s.seniority)] ?? s.seniority : null, s.region ? `region ${s.region}` : null].filter(Boolean).join(" · ");
  if (field === "industry") return String(s.industry ?? "");
  if (field === "place") return [s.city, s.state, s.country].filter(Boolean).join(", ") || "Not a place";
  if (field === "company") return String(s.name ?? "");
  return String(s.flag ?? "Flag as junk");
}

export function AiCleanup() {
  const [status, setStatus] = useState<AiCleanStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<string[]>([]);
  const load = useCallback(
    () =>
      engine<AiCleanStatus>("climbos_directory_ai_clean_status")
        .then((s) => {
          setStatus(s);
          setJobs((j) => [...new Set([...j.filter((id) => s.jobs.some((x) => x.id === id)), ...s.jobs.map((x) => x.id)])]);
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : "The clean-up couldn't be loaded.")),
    [],
  );
  useEffect(() => void load(), [load]);
  // While a clean-up job runs, the counts follow it (paused while the window is hidden).
  useEffect(() => {
    if (!jobs.length) return;
    const t = setInterval(() => !document.hidden && void load(), 3000);
    return () => clearInterval(t);
  }, [jobs.length, load]);
  const queued = (id: string | null | undefined) => {
    if (id) setJobs((j) => (j.includes(id) ? j : [...j, id]));
    void load();
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby="ai-cleanup-title">
      <div>
        <h2 id="ai-cleanup-title" className="text-section-title">
          AI clean-up
        </h2>
        <p className="truncate text-meta text-fg-2">After each import, local models fix what the rules couldn&apos;t; sure fixes apply, unsure ones wait here.</p>
      </div>
      <ErrorText>{error}</ErrorText>
      {status === null ? (
        <Card className="p-4">
          <PendingProgress pending stages={["Reading the clean-up's counts"]} expectedMs={1500} title="Loading the AI clean-up" />
        </Card>
      ) : (
        <>
          {jobs.map((id) => {
            const j = status.jobs.find((x) => x.id === id);
            return j ? (
              <LiveDirectoryJob
                key={id}
                id={id}
                title={j.payload?.move ? "Moving the clean-up's values to files" : j.payload?.mode === "apply" ? "Updating searches with the clean-up" : `Cleaning ${status.datasets.find((d) => d.id === j.dataset_id)?.name ?? "the directory"}`}
                initial={j.progress}
                stages={AI_CLEAN_STAGES}
                onEnd={() => void load()}
              />
            ) : null;
          })}
          <Switches status={status} onChanged={(s, job) => (setStatus({ ...status, switches: s }), queued(job))} onError={setError} />
          <FieldCounts status={status} onQueued={queued} onError={setError} />
          <Datasets status={status} onQueued={queued} onError={setError} />
          <ReviewList onQueued={queued} />
        </>
      )}
    </section>
  );
}

function Switches({ status, onChanged, onError }: { status: AiCleanStatus; onChanged: (s: AiCleanStatus["switches"], job: string | null) => void; onError: (e: string | null) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const flip = async (field: string, on: boolean) => {
    setBusy(field);
    onError(null);
    try {
      const r = await engine<{ switches: AiCleanStatus["switches"]; job_id: string | null }>("climbos_directory_ai_clean_switch", { field, on });
      onChanged(r.switches, r.job_id);
    } catch (e) {
      onError(e instanceof Error ? e.message : "That didn't save.");
    } finally {
      setBusy(null);
    }
  };
  const m = status.models;
  return (
    <Card className="p-4">
      <ul className="grid gap-3 sm:grid-cols-2">
        {FIELDS.map((f) => (
          <li key={f.value}>
            <Switch label={f.label} description={f.one} checked={status.switches[f.value]} disabled={busy !== null} onCheckedChange={(on) => void flip(f.value, on)} />
          </li>
        ))}
        <li>
          <Switch
            label="Qwen for the last unsure values"
            description="A few of the most-used values no other step could place (16 GB Macs and up)"
            checked={status.switches.qwen}
            disabled={busy !== null}
            onCheckedChange={(on) => void flip("qwen", on)}
          />
        </li>
      </ul>
      <p className="mt-3 text-meta text-fg-2">
        {m === null
          ? "Local models run in the climbOS app."
          : !m.embed && !m.entities
            ? "No local models on this Mac yet: rules only. Download them in Admin › Local AI models."
            : `On this Mac: ${[m.embed ? "e5" : null, m.entities ? "GLiNER" : null, m.llm ? "Qwen" : null].filter(Boolean).join(", ")}. Work waits while you use the Mac, on battery below 20% and when memory is short.`}
      </p>
    </Card>
  );
}

function FieldCounts({ status, onQueued, onError }: { status: AiCleanStatus; onQueued: (id: string | null) => void; onError: (e: string | null) => void }) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const undoField = async (field: Field, label: string) => {
    if (!(await confirm({ title: `Undo every ${label.toLowerCase()} fix?`, body: "Searches go back to what the import's rules said. The suggestions stay listed under Applied, and you can accept them again.", confirmLabel: "Undo all" }))) return;
    setBusy(field);
    onError(null);
    try {
      onQueued((await engine<{ job_id: string | null }>("climbos_directory_ai_clean_undo", { field })).job_id);
    } catch (e) {
      onError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  };
  const row = (f: (typeof FIELDS)[number]) => {
    const c = f.value === "junk" ? status.junk : status.fields[f.value];
    const applied = c.auto + c.accepted;
    return (
      <tr key={f.value} className="border-b border-line last:border-0">
        <th scope="row" className="px-4 py-2 text-left text-ui font-medium">
          {f.label}
        </th>
        <td className="px-3 py-2 text-right tnum">{n(c.auto)}</td>
        <td className="px-3 py-2 text-right tnum">{n(c.accepted)}</td>
        <td className="px-3 py-2 text-right tnum">{n(c.review)}</td>
        <td className="px-3 py-2 text-right tnum text-fg-2">{f.value === "junk" ? `${n(status.junk.flagged_rows)} rows hidden` : `${n(c.rows_fixed)} rows`}</td>
        <td className="px-4 py-2 text-right">
          {applied ? (
            <Button size="sm" variant="ghost" pending={busy === f.value} disabled={busy !== null} onClick={() => void undoField(f.value, f.label)}>
              Undo all
            </Button>
          ) : null}
        </td>
      </tr>
    );
  };
  return (
    <Card className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-ui">
        <thead>
          <tr className="border-b border-line text-meta text-fg-2">
            <th scope="col" className="px-4 py-2 text-left font-normal">
              Field
            </th>
            <th scope="col" className="px-3 py-2 text-right font-normal">
              Fixed automatically
            </th>
            <th scope="col" className="px-3 py-2 text-right font-normal">
              Accepted
            </th>
            <th scope="col" className="px-3 py-2 text-right font-normal">
              Waiting for review
            </th>
            <th scope="col" className="px-3 py-2 text-right font-normal">
              Rows affected
            </th>
            <th scope="col" className="px-4 py-2">
              <span className="sr-only">Undo</span>
            </th>
          </tr>
        </thead>
        <tbody>{FIELDS.map(row)}</tbody>
      </table>
    </Card>
  );
}

function Datasets({ status, onQueued, onError }: { status: AiCleanStatus; onQueued: (id: string | null) => void; onError: (e: string | null) => void }) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (id: string, what: "run" | "undo", name: string) => {
    if (what === "undo" && !(await confirm({ title: `Undo the fixes first made for ${name}?`, body: "Searches go back to what the import's rules said for those values, in every dataset that has them.", confirmLabel: "Undo" }))) return;
    setBusy(`${what}:${id}`);
    onError(null);
    try {
      const r = await engine<{ job_id: string | null }>(what === "run" ? "climbos_directory_ai_clean_start" : "climbos_directory_ai_clean_undo", { dataset_id: id });
      onQueued(r.job_id);
    } catch (e) {
      onError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  };
  const ready = status.datasets.filter((d) => d.status === "ready");
  if (!ready.length) return null;
  return (
    <Card className="overflow-hidden">
      <ul>
        {ready.map((d) => {
          const f = d.progress?.fields ?? {};
          const fixed = (["title", "company", "industry", "place"] as const).reduce((s, k) => s + (f[k]?.auto ?? 0), 0);
          const review = (["title", "company", "industry", "place", "junk"] as const).reduce((s, k) => s + (f[k]?.review ?? 0), 0);
          const found = (["title", "company", "industry", "place"] as const).reduce((s, k) => s + (f[k]?.found ?? 0), 0);
          const cached = (["title", "company", "industry", "place"] as const).reduce((s, k) => s + (f[k]?.cached ?? 0), 0);
          const line =
            d.job_status === "done"
              ? `${n(found)} values looked at (${n(cached)} already known), ${n(fixed)} fixed automatically, ${n(review)} to review`
              : d.job_status === "failed"
                ? d.error ?? "Stopped"
                : d.job_status
                  ? "Running"
                  : "Not cleaned yet";
          return (
            <li key={d.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 last:border-0">
              <div className="min-w-0 flex-1 basis-72">
                <p className="truncate text-ui font-medium">{d.name}</p>
                <p className="truncate text-meta text-fg-2">{line}</p>
              </div>
              <Button size="sm" variant="secondary" pending={busy === `run:${d.id}`} disabled={busy !== null || d.job_status === "running" || d.job_status === "queued"} onClick={() => void act(d.id, "run", d.name)}>
                {d.job_status ? "Run again" : "Run"}
              </Button>
              {d.job_status === "done" && fixed ? (
                <Button size="sm" variant="ghost" pending={busy === `undo:${d.id}`} disabled={busy !== null} onClick={() => void act(d.id, "undo", d.name)}>
                  Undo its fixes
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export function ReviewList({ onQueued }: { onQueued: (id: string | null) => void }) {
  const [field, setField] = useState<Field>("title");
  const [view, setView] = useState<"review" | "applied">("review");
  const [items, setItems] = useState<ReviewItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [above, setAbove] = useState<number | null>(90);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = async (more = false, f: Field = field, v: "review" | "applied" = view) => {
    try {
      const r = await engine<{ total: number; items: ReviewItem[] }>("climbos_directory_ai_clean_review", { field: f, status: v, lim: 50, offset: more ? (items?.length ?? 0) : 0 });
      setItems((cur) => (more && cur ? [...cur, ...r.items] : r.items));
      setTotal(r.total);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The list couldn't be loaded.");
    }
  };
  // The first page once; after that, choosing a field or view loads its own.
  const first = useRef(false);
  useEffect(() => {
    if (first.current) return;
    first.current = true;
    void engine<{ total: number; items: ReviewItem[] }>("climbos_directory_ai_clean_review", { field: "title", status: "review", lim: 50, offset: 0 })
      .then((r) => {
        setItems(r.items);
        setTotal(r.total);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "The list couldn't be loaded."));
  }, []);
  const choose = (f: Field, v: "review" | "applied") => {
    setField(f);
    setView(v);
    setItems(null);
    setSelected(new Set());
    void load(false, f, v);
  };

  const run = async (label: string, name: string, args: Record<string, unknown>) => {
    setBusy(label);
    setError(null);
    setNote(null);
    try {
      const r = await engine<{ changed: number; job_id: string | null }>(name, { field, ...args });
      setNote(r.changed ? `${n(r.changed)} ${r.changed === 1 ? "value" : "values"} ${label}. Searches update in the background.` : "Nothing changed.");
      setSelected(new Set());
      onQueued(r.job_id);
      await load(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  };
  const keys = [...selected];
  const all = items ?? [];
  const allPicked = all.length > 0 && all.every((i) => selected.has(i.key));

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented aria-label="Field" size="sm" value={field} onValueChange={(v) => choose(v as Field, view)} options={FIELDS.map((f) => ({ value: f.value, label: f.label }))} />
        <Segmented
          aria-label="Which suggestions"
          size="sm"
          value={view}
          onValueChange={(v) => choose(field, v as "review" | "applied")}
          options={[
            { value: "review", label: "Waiting for review" },
            { value: "applied", label: "Applied" },
          ]}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {view === "review" ? (
          <>
            <Button size="sm" disabled={!keys.length || busy !== null} pending={busy === "accepted"} onClick={() => void run("accepted", "climbos_directory_ai_clean_decide", { keys, decision: "accept" })}>
              Accept{keys.length ? ` ${n(keys.length)}` : ""}
            </Button>
            <Button size="sm" variant="secondary" disabled={!keys.length || busy !== null} pending={busy === "rejected"} onClick={() => void run("rejected", "climbos_directory_ai_clean_decide", { keys, decision: "reject" })}>
              Reject{keys.length ? ` ${n(keys.length)}` : ""}
            </Button>
            <span className="ml-auto flex items-center gap-2 text-ui text-fg-2">
              Accept all above
              <NumberInput size="sm" className="w-16" min={50} max={100} value={above} onValueChange={setAbove} aria-label="Confidence to accept above, in percent" />%
              <Button
                size="sm"
                variant="secondary"
                disabled={above === null || !total || busy !== null}
                pending={busy === "accepted above"}
                onClick={() => void run("accepted above", "climbos_directory_ai_clean_decide", { min_confidence: (above ?? 100) / 100, decision: "accept" })}
              >
                Accept
              </Button>
            </span>
          </>
        ) : (
          <Button size="sm" variant="secondary" disabled={!keys.length || busy !== null} pending={busy === "undone"} onClick={() => void run("undone", "climbos_directory_ai_clean_undo", { keys })}>
            Undo{keys.length ? ` ${n(keys.length)}` : ""}
          </Button>
        )}
      </div>
      <ErrorText>{error}</ErrorText>
      {note ? <p className="text-meta text-fg-2">{note}</p> : null}
      {items === null ? (
        <PendingProgress pending stages={["Loading suggestions"]} expectedMs={1200} title="Loading suggestions" />
      ) : !items.length ? (
        <p className="py-4 text-center text-ui text-fg-2">{view === "review" ? "Nothing waits for review here." : "Nothing applied here yet."}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-ui">
            <thead>
              <tr className="border-b border-line text-meta text-fg-2">
                <th scope="col" className="w-8 py-2 pr-2 text-left font-normal">
                  <Checkbox aria-label="Choose every value shown" checked={allPicked} onCheckedChange={(on: boolean) => setSelected(on ? new Set(all.map((i) => i.key)) : new Set())} />
                </th>
                <th scope="col" className="py-2 pr-3 text-left font-normal">
                  Original
                </th>
                <th scope="col" className="py-2 pr-3 text-left font-normal">
                  Suggestion
                </th>
                <th scope="col" className="py-2 pr-3 text-right font-normal">
                  Confidence
                </th>
                <th scope="col" className="py-2 text-right font-normal">
                  Rows
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.key} className="border-b border-line align-top last:border-0">
                  <td className="py-2 pr-2">
                    <Checkbox
                      aria-label={`Choose ${i.value}`}
                      checked={selected.has(i.key)}
                      onCheckedChange={(on: boolean) =>
                        setSelected((s) => {
                          const next = new Set(s);
                          if (on) next.add(i.key);
                          else next.delete(i.key);
                          return next;
                        })
                      }
                    />
                  </td>
                  <td className="max-w-64 py-2 pr-3">
                    <p className="truncate">{i.value}</p>
                    {i.examples.length ? <p className="truncate text-meta text-fg-2">e.g. {i.examples.join(", ")}</p> : null}
                  </td>
                  <td className="max-w-72 py-2 pr-3">
                    <p className="truncate font-medium">{describeSuggestion(field, i.suggestion)}</p>
                    <p className="truncate text-meta text-fg-2">
                      {METHOD[i.cleaned_by] ?? i.cleaned_by}
                      {i.reason ? ` · ${i.reason}` : ""}
                    </p>
                  </td>
                  <td className="py-2 pr-3 text-right tnum">{pct(i.confidence)}</td>
                  <td className="py-2 text-right tnum">{n(i.rows)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {items.length < total ? (
            <Button size="sm" variant="ghost" className="mt-2" onClick={() => void load(true)}>
              Show more ({n(total - items.length)} left)
            </Button>
          ) : null}
        </div>
      )}
    </Card>
  );
}
