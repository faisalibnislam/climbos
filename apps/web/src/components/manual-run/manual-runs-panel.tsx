"use client";

// Manual runs in the background (docs/intelligence-reference.md, "Manual
// runs"): bulk Enrich and Check buying intent runs started from a list keep
// going after the dialog closes. This panel lists this workspace's runs from
// the last few hours: running ones with the bar, what's happening and what's
// slow, and Cancel; finished ones with their summary. It shows nothing when
// there are none.

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { refreshEverything } from "@/lib/data-changed";
import { cancelManualRun } from "@/app/manual-run-actions";
import { JobProgressPanel } from "@/components/progress";
import { Button } from "@/components/ui";
import type { JobProgressInfo, JobStatus } from "@/lib/jobs";
import { KIND_TITLE, RUN_STAGES, type ManualKind, type ManualTarget, type RunResult } from "@/lib/manual-run";
import { MANUAL_RUN_EVENT, ManualRunDialog, touchedPeople } from "./manual-run-dialog";
import { RunSummary } from "./run-summary";

type Row = {
  id: string;
  kind: "enrich_now" | "intent_check_now" | "directory_enrich_now";
  status: JobStatus;
  payload: { dry_run?: boolean; company_ids?: string[]; contact_ids?: string[]; person_ids?: number[] } | null;
  progress: JobProgressInfo | null;
  result: RunResult | null;
  error: string | null;
  attempts: number;
  created_at: string;
  finished_at: string | null;
  cancel_requested_at: string | null;
};

const KINDS = ["enrich_now", "intent_check_now", "directory_enrich_now"];
const HOURS = 6;
const kindOf = (k: Row["kind"]): ManualKind => (k === "intent_check_now" ? "intent" : "enrich");

export function ManualRunsPanel() {
  const params = useParams<{ slug?: string }>();
  const slug = typeof params?.slug === "string" ? params.slug : null;
  const [rows, setRows] = useState<Row[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  // "Run again on the ones that didn't finish" from a finished run's details.
  const [again, setAgain] = useState<{ kind: ManualKind; target: ManualTarget; count: number; canPay: boolean } | null>(null);

  const load = useCallback(async () => {
    if (!slug) return [] as Row[];
    const { createClient } = await import("@/lib/supabase/client");
    const supabase = createClient();
    const ws = (await supabase.from("workspaces").select("id").eq("slug", slug).maybeSingle()).data as { id: string } | null;
    if (!ws) return [];
    const since = new Date(Date.now() - HOURS * 3600_000).toISOString();
    const { data } = await supabase
      .from("job_requests")
      .select("id, kind, status, payload, progress, result, error, attempts, created_at, finished_at, cancel_requested_at")
      .eq("workspace_id", ws.id)
      .in("kind", KINDS)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(20);
    const list = ((data ?? []) as Row[]).filter((r) => !r.payload?.dry_run).slice(0, 6);
    setRows(list);
    return list;
  }, [slug]);

  // A run that ends while its dialog is closed (every background run, or one hidden) reloads the page too.
  const router = useRouter();
  const live = useRef<Set<string> | null>(null);
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const list = await load().catch(() => null);
      if (stop) return;
      if (!list) {
        timer = setTimeout(tick, 20_000);
        return;
      }
      const ended = live.current ? list.filter((r) => live.current!.has(r.id) && (r.status === "done" || r.status === "failed")) : [];
      live.current = new Set(list.filter((r) => r.status === "queued" || r.status === "running").map((r) => r.id));
      if (ended.length) refreshEverything(router, { source: "manual-run", directoryPersonIds: ended.flatMap((r) => touchedPeople(r.result) ?? []) });
      const busy = list.some((r) => r.status === "queued" || r.status === "running");
      timer = setTimeout(tick, document.hidden ? 30_000 : busy ? 2_000 : 20_000);
    };
    void tick();
    const now = () => {
      if (timer) clearTimeout(timer);
      void tick();
    };
    window.addEventListener(MANUAL_RUN_EVENT, now);
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener(MANUAL_RUN_EVENT, now);
    };
  }, [load, router]);

  const shown = rows.filter((r) => !hidden.has(r.id));
  if (!shown.length) return null;
  return (
    <section aria-label="Manual runs" className="mb-4 flex flex-col gap-2 rounded-card border border-line bg-surface p-3">
      <h2 className="text-section-title">Manual runs</h2>
      <ul className="flex flex-col gap-2">
        {shown.map((r) => {
          const kind = kindOf(r.kind);
          const n = r.payload?.company_ids?.length ?? r.payload?.contact_ids?.length ?? r.payload?.person_ids?.length ?? null;
          const title = `${KIND_TITLE[kind]}${r.kind === "directory_enrich_now" ? " (Directory)" : ""}${n ? `: ${n.toLocaleString("en-GB")} ${n === 1 ? "record" : "records"}` : ""}`;
          const running = r.status === "queued" || r.status === "running";
          return (
            <li key={r.id} className="flex flex-col gap-2">
              {running ? (
                <>
                  <JobProgressPanel
                    job={{ state: "waiting", status: r.status as "queued" | "running", retrying: r.attempts > 0 && r.status === "queued", progress: r.progress, startedAt: Date.parse(r.created_at) }}
                    title={title}
                    stages={RUN_STAGES[kind]}
                    compact
                  />
                  <div className="flex justify-end">
                    <Button type="button" size="sm" variant="ghost" disabled={!!r.cancel_requested_at} onClick={() => void cancelManualRun(r.id).then(() => load())}>
                      {r.cancel_requested_at ? "Cancelling…" : "Cancel run"}
                    </Button>
                  </div>
                </>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <p className={`min-w-0 flex-1 truncate text-ui ${r.status === "failed" ? "text-red" : ""}`}>
                    <span className="font-medium">{title}</span> · {r.status === "failed" ? r.error : r.result?.message}
                  </p>
                  {r.status === "done" && r.result ? (
                    <Button type="button" size="sm" variant="ghost" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
                      {open === r.id ? "Hide details" : "Details"}
                    </Button>
                  ) : null}
                  <Button type="button" size="sm" variant="ghost" onClick={() => setHidden(new Set([...hidden, r.id]))}>
                    Dismiss
                  </Button>
                </div>
              )}
              {open === r.id && r.result ? (
                <RunSummary
                  result={r.result}
                  // Paid lookups again only if the run had them (start_manual_run checks the role once more).
                  onRunLeftOver={(target, count) => setAgain({ kind, target, count, canPay: !!r.result?.include_paid })}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
      {again && slug ? (
        <ManualRunDialog
          open
          onOpenChange={(o) => !o && setAgain(null)}
          slug={slug}
          kind={again.kind}
          target={again.target}
          what={`the ${again.count === 1 ? "one" : again.count.toLocaleString("en-GB")} that didn't finish`}
          count={again.count}
          canPay={again.canPay}
        />
      ) : null}
    </section>
  );
}
