"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, ErrorText, NumberInput, Pill } from "@/components/ui";
import { createClient } from "@/lib/supabase/client";

// The Mac app only (NEXT_PUBLIC_CLIMBOS_LOCAL): the merged-record layers of
// docs/Plan.md 10.17, answered by the engine (apps/mac/src/engine/directory/rpc.ts).
//   PossibleDuplicates  people and companies that look like the same one but
//                       weren't merged automatically: merge them or keep them apart
//   TrustRanking        which sources win when they disagree (platform owners);
//                       saving rebuilds every merged record as a job with a bar

async function engine<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await createClient().rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

type Side = Record<string, string | number | null> | null;
type Candidate = { id: string; record_type: "person" | "company"; score: number; reasons: string[]; a: Side; b: Side };

const line = (r: Side, type: Candidate["record_type"]) => {
  if (!r) return "No longer in the directory";
  const parts =
    type === "person"
      ? [r.full_name, r.title, r.company_name ?? r.company_domain, [r.city, r.state, r.country].filter(Boolean).join(", "), r.email, r.phone]
      : [r.name, r.domain, [r.city, r.state, r.country].filter(Boolean).join(", "), r.people !== null && r.people !== undefined ? `${r.people} people` : null];
  return parts.filter((x) => x !== null && x !== undefined && x !== "").join(" · ");
};

export function PossibleDuplicates() {
  const [list, setList] = useState<Candidate[] | null>(null);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    engine<{ total: number; candidates: Candidate[] }>("climbos_directory_candidates", { lim: 50 })
      .then((r) => {
        setList(r.candidates);
        setTotal(r.total);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "The list couldn't be loaded."));
  useEffect(() => void load(), []);

  const decide = async (id: string, decision: "merge" | "separate") => {
    setBusy(id);
    setError(null);
    try {
      await engine("climbos_directory_decide", { id, decision });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-section-title">Possible duplicates{total ? ` (${total.toLocaleString("en-GB")})` : ""}</h2>
      <ErrorText>{error}</ErrorText>
      <Card className="overflow-hidden">
        {list === null ? (
          <p className="px-4 py-6 text-center text-ui text-fg-2">Loading…</p>
        ) : list.length === 0 ? (
          <p className="px-4 py-6 text-center text-ui text-fg-2">Nothing to review. Sure matches are merged automatically.</p>
        ) : (
          <ul>
            {list.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 last:border-0">
                <div className="min-w-0 flex-1 basis-80">
                  <p className="flex flex-wrap items-center gap-2 text-ui">
                    <Pill tone="info">{Math.round(c.score * 100)}% alike</Pill>
                    <span className="text-fg-2">{c.record_type === "person" ? "People" : "Companies"}: {c.reasons.join(", ")}</span>
                  </p>
                  <p className="truncate text-meta">{line(c.a, c.record_type)}</p>
                  <p className="truncate text-meta">{line(c.b, c.record_type)}</p>
                </div>
                <Button size="sm" pending={busy === c.id} onClick={() => void decide(c.id, "merge")}>
                  Merge
                </Button>
                <Button size="sm" variant="secondary" disabled={busy === c.id} onClick={() => void decide(c.id, "separate")}>
                  Not the same
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </section>
  );
}

type TrustSource = { source: string; label: string; trust: number };

const LABELS: Record<string, string> = {
  edit: "Team edits",
  workspace: "Fixes from workspaces",
  reacher: "Mailbox checks (Reacher)",
  email_check: "Free email checks",
  directory: "Other records of the same person",
  match: "Automatic matching",
  dataset: "Datasets (default)",
  site: "Company websites",
  web_search: "Web search",
  from_email: "Company domain taken from an email address",
};

export function TrustRanking({ owner }: { owner: boolean }) {
  const router = useRouter();
  const [sources, setSources] = useState<TrustSource[] | null>(null);
  const [values, setValues] = useState<Record<string, number | null>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    engine<{ sources: TrustSource[] }>("climbos_directory_trust")
      .then((r) => {
        setSources(r.sources);
        setValues(Object.fromEntries(r.sources.map((s) => [s.source, s.trust])));
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "The ranking couldn't be loaded."));
  }, []);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const changed = Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== null && v !== sources?.find((s) => s.source === k)?.trust));
      if (!Object.keys(changed).length) return setNote("Nothing changed.");
      const r = await engine<{ job_id: string | null; note?: string }>("climbos_directory_save_trust", { trust: changed });
      setNote(r.note ?? "Saved. Every merged record is being rebuilt; the bar is under Recent jobs.");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't save.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-4">
      <div className="flex flex-col gap-3">
        <p className="text-meta text-fg-2">When sources disagree, a verified value wins, then the more trusted source (0–999), then the newer value.</p>
        <ErrorText>{error}</ErrorText>
        {sources === null ? (
          <p className="text-ui text-fg-2">Loading…</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {sources.map((s) => (
              <li key={s.source} className="flex items-center justify-between gap-3 text-ui">
                <span className="min-w-0 truncate">{LABELS[s.source] ?? s.label}</span>
                {owner ? (
                  <NumberInput size="sm" className="w-20 shrink-0" min={0} max={999} value={values[s.source] ?? null} onValueChange={(v) => setValues((x) => ({ ...x, [s.source]: v }))} aria-label={`Trust for ${LABELS[s.source] ?? s.label}`} />
                ) : (
                  <span className="tnum text-fg-2">{s.trust}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {owner && sources ? (
          <Button size="sm" pending={busy} onClick={() => void save()} className="self-start">
            Save and rebuild
          </Button>
        ) : null}
        {note ? <p className="text-meta text-fg-2">{note}</p> : null}
      </div>
    </Card>
  );
}
