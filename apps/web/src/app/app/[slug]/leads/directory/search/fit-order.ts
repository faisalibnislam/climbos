"use client";

// The Directory's "Best fit" order in the window: each loaded person scored
// against the business profile (packages/leads directory-fit.ts), with e5's
// meaning for titles and industries the rules don't read. Only the values on
// the pages shown are sent to e5, once each. A page waits for its meaning
// (a couple of hundred milliseconds, 2 s at most) before it shows, so rows
// never jump after they appear; without the engine the rules alone order it.

import { useEffect, useMemo, useRef, useState } from "react";
import { fitIsEmpty, meaningWanted, personFit, rankByFit, type FitMeaning, type FitProfile, type PersonFit } from "@climbos/leads/business-profile";
import type { DirectoryPerson } from "@/lib/directory-search";
import type { DirectoryAiClient } from "@/lib/directory-ai";

type Hit = { i: number; score: number } | null;

/** How long a page waits for e5 before it shows in the rules' order. */
export const MEANING_WAIT_MS = 2_000;

export function useFitOrder({ ws, ai, fit, people, pageSize, on }: { ws: string; ai: DirectoryAiClient; fit: FitProfile | null; people: DirectoryPerson[]; pageSize: number; on: boolean }) {
  const active = on && !!fit && !fitIsEmpty(fit);
  const anchorsKey = fit ? JSON.stringify(fit.anchors) : "";
  const [meaning, setMeaning] = useState<{ key: string; titles: Map<string, Hit>; industries: Map<string, Hit> }>(() => ({ key: anchorsKey, titles: new Map(), industries: new Map() }));
  // New anchors (the profile changed): what e5 said before no longer applies.
  const known = useMemo(() => (meaning.key === anchorsKey ? meaning : { key: anchorsKey, titles: new Map<string, Hit>(), industries: new Map<string, Hit>() }), [meaning, anchorsKey]);
  const [ms, setMs] = useState<number | null>(null);
  const inFlight = useRef<string | null>(null);

  const useMeaning = active && ai.available && !!fit && (fit.anchors.titles.length > 0 || fit.anchors.industries.length > 0);
  const wanted = useMemo(
    () => (useMeaning ? meaningWanted(people, { titles: new Set(known.titles.keys()), industries: new Set(known.industries.keys()) }) : { titles: [], industries: [] }),
    [useMeaning, people, known],
  );
  const wantKey = `${anchorsKey}|${wanted.titles.join("\u0000")}|${wanted.industries.join("\u0000")}`;
  const need = wanted.titles.length + wanted.industries.length > 0;

  useEffect(() => {
    if (!need || !fit || inFlight.current === wantKey) return;
    inFlight.current = wantKey;
    const ctl = new AbortController();
    const t0 = performance.now();
    const titles = fit.anchors.titles.length ? wanted.titles : [];
    const industries = fit.anchors.industries.length ? wanted.industries : [];
    const timer = setTimeout(() => ctl.abort(), MEANING_WAIT_MS);
    const settle = (answer: Awaited<ReturnType<DirectoryAiClient["meaning"]>>) => {
      const sets = answer?.sets ?? null;
      setMeaning((cur) => {
        const base = cur.key === anchorsKey ? cur : { key: anchorsKey, titles: new Map<string, Hit>(), industries: new Map<string, Hit>() };
        const t = new Map(base.titles);
        const ind = new Map(base.industries);
        // Every value asked gets an answer, null when e5 had none, so the page shows either way.
        wanted.titles.forEach((v, k) => t.set(v, (titles.length ? sets?.[0]?.best[k] : null) ?? null));
        wanted.industries.forEach((v, k) => ind.set(v, (industries.length ? sets?.[1]?.best[k] : null) ?? null));
        return { key: anchorsKey, titles: t, industries: ind };
      });
      setMs(Math.round(performance.now() - t0));
      inFlight.current = null;
    };
    ai.meaning(ws, [{ anchors: fit.anchors.titles, texts: titles }, { anchors: fit.anchors.industries, texts: industries }], ctl.signal).then(settle, () => settle(null)).finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      // A newer page asks again; this answer still fills what it covers.
    };
  }, [need, wantKey, fit, wanted, ai, ws, anchorsKey]);

  const fits = useMemo(() => {
    const out = new Map<number, PersonFit>();
    if (!active || !fit) return out;
    for (const p of people) {
      const m: FitMeaning = { title: p.job_title ? (known.titles.get(p.job_title) ?? null) : null, industry: p.company?.industry ? (known.industries.get(p.company.industry) ?? null) : null };
      out.set(p.id, personFit(fit, p, m));
    }
    return out;
  }, [active, fit, people, known]);

  // The pages whose meaning is in (all of them without the engine), in fit order page by page.
  const ready = useMemo(() => {
    if (!active) return people.length;
    if (!useMeaning) return people.length;
    const size = Math.max(1, pageSize);
    let n = 0;
    for (let i = 0; i < people.length; i += size) {
      const page = people.slice(i, i + size);
      const done = page.every((p) => (!p.job_title || !fit!.anchors.titles.length || known.titles.has(p.job_title)) && (!p.company?.industry || !fit!.anchors.industries.length || known.industries.has(p.company.industry)));
      if (!done) break;
      n = i + page.length;
    }
    return n;
  }, [active, useMeaning, people, pageSize, known, fit]);

  const order = useMemo(() => (active ? rankByFit(people.slice(0, ready), fits, pageSize) : people), [active, people, ready, fits, pageSize]);
  return { active, order, fits, waiting: active && ready < people.length, ms };
}
