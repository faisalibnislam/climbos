// Smart search in the window (docs/intelligence-reference.md "Search"): the
// rules read the query as it's typed (instant, in the browser); in the Mac app
// the engine then adds meaning (titles and industries by e5) and the small
// Qwen's questions for leftover words, within a few hundred milliseconds.
// Without the Mac (the web app) the rules are the whole reading.

"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import { useEffect, useMemo, useRef, useState } from "react";
import { loadPlaces, needsPlaces, placesLoaded } from "@climbos/leads/directory-fields";
import { parseCached, type Chip, type DynamicVocab, type PageId, type PaletteItem, type ParseResult } from "@climbos/leads/search";

export type SmartClient = {
  /** True in the Mac app, where the engine answers climbos_smart_parse. */
  available: boolean;
  parse(ws: string, page: PageId, q: string, signal?: AbortSignal): Promise<ParseResult | null>;
  palette(ws: string, q: string, pages: { id: string; label: string; kind: string; hint?: string }[], signal?: AbortSignal): Promise<PaletteItem[]>;
};

/** The Mac app (its Next.js build or the desktop bundle) has the engine. */
export const hasEngine = () => process.env.NEXT_PUBLIC_CLIMBOS_LOCAL === "1" || process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1";

export function createSmartClient(supabase: SupabaseClient, available = hasEngine()): SmartClient {
  return {
    available,
    async parse(ws, page, q, signal) {
      if (!available) return null;
      let call = supabase.rpc("climbos_smart_parse", { ws, page, q });
      if (signal) call = call.abortSignal(signal);
      const { data, error } = await call;
      return error ? null : (data as ParseResult);
    },
    async palette(ws, q, pages, signal) {
      if (!available) return [];
      let call = supabase.rpc("climbos_smart_palette", { ws, q, pages });
      if (signal) call = call.abortSignal(signal);
      const { data, error } = await call;
      return error ? [] : ((data as { items?: PaletteItem[] })?.items ?? []);
    },
  };
}

/** No engine (tests, the web app): the rules only. */
export const rulesOnly: SmartClient = { available: false, parse: async () => null, palette: async () => [] };

/**
 * The reading of `text` on `page`: the rules' at once, then the engine's
 * (meaning and the model) when it arrives for the same text. `pending` is
 * true while the engine is reading.
 */
export function useSmartParse({ ws, page, text, client, vocab, debounceMs = 250 }: { ws: string; page: PageId; text: string; client: SmartClient; vocab?: DynamicVocab; debounceMs?: number }) {
  const version = useMemo(() => (vocab ? `${vocab.topics?.length ?? 0}:${vocab.technologies?.length ?? 0}` : ""), [vocab]);
  // "near Chicago" needs the place list: it loads (once, lazily) when such words are typed, then the rules read again.
  const [placesTick, setPlacesTick] = useState(0);
  const wantsPlaces = needsPlaces(text) && !placesLoaded();
  useEffect(() => {
    if (!wantsPlaces) return;
    let live = true;
    void loadPlaces().then(() => live && setPlacesTick((n) => n + 1)).catch(() => {});
    return () => {
      live = false;
    };
  }, [wantsPlaces]);
  const rules = useMemo(() => parseCached(text, { page, vocab, vocabVersion: version }), [text, page, vocab, version, placesTick]); // eslint-disable-line react-hooks/exhaustive-deps
  const [engine, setEngine] = useState<ParseResult | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const cache = useRef(new Map<string, ParseResult>());
  // The engine is asked only when the rules left something to read by meaning or by the model.
  const worth = client.available && text.trim().length >= 3 && (rules.meaning.length > 0 || rules.keywords.trim().length > 0);
  useEffect(() => {
    if (!worth) return;
    const key = `${page}\u0000${text}`;
    const hit = cache.current.get(key);
    if (hit) {
      queueMicrotask(() => setEngine(hit));
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      setPending(text);
      try {
        const r = await client.parse(ws, page, text, ctl.signal);
        if (ctl.signal.aborted || !r) return;
        cache.current.set(key, r);
        setEngine(r);
      } catch {
        // Offline or aborted: the rules' reading stands.
      } finally {
        if (!ctl.signal.aborted) setPending(null);
      }
    }, debounceMs);
    return () => {
      clearTimeout(t);
      ctl.abort();
      setPending(null);
    };
  }, [worth, ws, page, text, client, debounceMs]);
  const result = engine && engine.text === text && engine.page === page ? engine : rules;
  return { result, rules, pending: pending === text };
}

/** Words without the ones a question was about (its answer made them a chip). */
export function withoutWords(keywords: string, words: string): string {
  const drop = words.toLowerCase().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  const left = [...drop];
  for (const w of keywords.split(/\s+/).filter(Boolean)) {
    const i = left.indexOf(w.toLowerCase());
    if (i >= 0) left.splice(i, 1);
    else out.push(w);
  }
  return out.join(" ");
}

/** Chips without the ones taken off for this text (so a late reading doesn't bring them back). */
export const withoutDismissed = (chips: Chip[], dismissed: ReadonlySet<string>) => chips.filter((c) => !dismissed.has(c.id));
