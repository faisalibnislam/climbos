"use client";

// Suggested searches from the business profile, at the top of the Directory
// when no search is set: 2 to 4 ready searches, each with a one-line "why
// suggested". The Mac's small local Qwen picks them (kept per profile version,
// here and in the engine); the rules make them when it can't. One click applies
// the search's filters. An empty profile shows a one-line nudge, never made-up
// searches.

import Link from "next/link";
import { useEffect, useState } from "react";
import { modelSuggestions, type DirectoryProfileAi, type DirectorySuggestion } from "@climbos/leads/business-profile";
import type { DirectoryAiClient } from "@/lib/directory-ai";
import { Tooltip } from "@/components/ui";
import { WaitProgress } from "./parts";

const cacheKey = (ws: string) => `climbos:directory-suggestions:${ws}`;

type Cached = { version: string; items: DirectorySuggestion[] };

function readCache(ws: string, version: string): DirectorySuggestion[] | null {
  try {
    const c = JSON.parse(window.localStorage.getItem(cacheKey(ws)) ?? "null") as Cached | null;
    return c && c.version === version && Array.isArray(c.items) && c.items.length ? c.items : null;
  } catch {
    return null;
  }
}

function writeCache(ws: string, version: string, items: DirectorySuggestion[]) {
  try {
    window.localStorage.setItem(cacheKey(ws), JSON.stringify({ version, items } satisfies Cached));
  } catch {
    // Private mode or full storage: they're made again next time.
  }
}

/** The suggestions for this profile version: the kept ones, else the local model's, else the rules'. */
export function useSuggestions(ws: string, profile: DirectoryProfileAi | null, ai: DirectoryAiClient) {
  const version = profile?.version ?? "";
  const [state, setState] = useState<{ version: string; items: DirectorySuggestion[] | null }>({ version: "", items: null });
  useEffect(() => {
    if (!profile) return;
    const kept = readCache(ws, profile.version);
    if (kept) {
      queueMicrotask(() => setState({ version: profile.version, items: kept }));
      return;
    }
    if (!ai.available) {
      queueMicrotask(() => setState({ version: profile.version, items: profile.rules }));
      return;
    }
    const ctl = new AbortController();
    ai.suggest(ws, profile, ctl.signal).then(
      (r) => {
        if (ctl.signal.aborted) return;
        const model = r?.source === "model" ? modelSuggestions(profile, r.searches) : null;
        const items = model ?? profile.rules;
        // Only the model's are kept: the rules are instant, and the model may answer next time.
        if (model) writeCache(ws, profile.version, model);
        setState({ version: profile.version, items });
      },
      () => {
        if (!ctl.signal.aborted) setState({ version: profile.version, items: profile.rules });
      },
    );
    return () => ctl.abort();
  }, [ws, profile, ai]);
  const items = state.version === version ? state.items : null;
  return { items, pending: !!profile && items === null };
}

export function SuggestedSearches({ ws, slug, profile, ai, onApply }: { ws: string; slug: string; profile: DirectoryProfileAi | null; ai: DirectoryAiClient; onApply: (s: DirectorySuggestion) => void }) {
  const { items, pending } = useSuggestions(ws, profile, ai);
  if (!profile) {
    return (
      <p className="text-meta text-fg-2" data-testid="suggestions-nudge">
        Add who you sell to in your <Link href={`/app/${slug}/settings/business`} className="text-sage hover:underline">business profile</Link> to get suggested searches.
      </p>
    );
  }
  return (
    <section aria-label="Suggested searches" className="flex flex-col gap-2">
      <h2 className="text-ui font-medium">Suggested from your business profile</h2>
      <WaitProgress pending={pending} title="Drafting searches from your profile" stages={["Reading who you sell to", "The local AI is picking searches, the slow part while it loads"]} expectedMs={4_000} />
      {items?.length ? (
        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {items.map((s) => (
            <li key={s.id} className="min-w-0">
              <Tooltip content={s.why} className="flex w-full min-w-0">
                <button
                  type="button"
                  onClick={() => onApply(s)}
                  className="flex w-full min-w-0 flex-col items-start gap-0.5 rounded-card border border-line bg-surface px-3 py-2 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-sage"
                >
                  <span className="w-full truncate text-ui font-medium">{s.title}</span>
                  <span className="w-full truncate text-meta text-fg-2">{s.why}</span>
                </button>
              </Tooltip>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
