"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, ErrorText, NumberInput } from "@/components/ui";
import { createClient } from "@/lib/supabase/client";

// The Mac app only (NEXT_PUBLIC_CLIMBOS_LOCAL): the merged-record layers of
// docs/Plan.md 10.17, answered by the engine (apps/mac/src/engine/directory/rpc.ts).
//   PossibleDuplicates  people and companies that look like the same one but
//                       weren't merged automatically: merge them or keep them apart,
//                       one pair or many at a time (duplicates.tsx)
//   TrustRanking        which sources win when they disagree (platform owners);
//                       saving rebuilds every merged record as a job with a bar

export { PossibleDuplicates } from "./duplicates";

async function engine<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await createClient().rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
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
  from_email: "Company domain from an email address",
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
                <span className="min-w-0">{LABELS[s.source] ?? s.label}</span>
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
