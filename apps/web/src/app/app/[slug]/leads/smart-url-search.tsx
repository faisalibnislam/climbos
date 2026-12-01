"use client";

// The plain-language search for the Leads lists whose filters live in the
// address (Companies, People, Lists, Signals, Intent, Opportunities, Tenders;
// docs/intelligence-reference.md "Search"). It replaces UrlSearch: what's
// typed is read as chips that become the page's own parameters (category,
// kind, since_days, band…), the words left over become ?q=, and the page's
// other parameters stay. sq keeps the words as typed and sk which parameters
// the reading set, so the next reading clears only those. The keyword search
// runs 300ms after the last key, as before; the Mac's meaning and model
// readings land a moment later.

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { applyToParams, parseCached, toParams, type Ambiguity, type Chip, type Choice, type DynamicVocab, type PageId, type ParseResult } from "@climbos/leads/search";
import { SmartSearchBox } from "@/components/smart-search/smart-search-box";
import { ProfileChipsRow, useProfileChips } from "@/components/smart-search/profile-chips";
import type { ProfileChips } from "@climbos/leads/business-profile";
import { createClient } from "@/lib/supabase/client";
import { createSmartClient, useSmartParse, withoutWords, type SmartClient } from "@/lib/smart-search";

type Answers = { chips: Chip[]; words: string[]; ids: string[]; gone: string[] };
const NONE: Answers = { chips: [], words: [], ids: [], gone: [] };

export function SmartUrlSearch({
  ws,
  page,
  placeholder,
  label,
  vocab,
  target,
  smart,
  profile,
  debounceMs = 300,
}: {
  ws: string;
  page: Exclude<PageId, "find">;
  placeholder: string;
  label: string;
  vocab?: DynamicVocab;
  /** Where the filters apply, when not this page (Lists: the Companies page). */
  target?: string;
  smart?: SmartClient;
  /** The business profile's default chips (tests pass them; else read in the window). */
  profile?: ProfileChips | null;
  debounceMs?: number;
}) {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const client = useMemo(() => smart ?? createSmartClient(createClient()), [smart]);
  const fromUrl = sp.get("sq") ?? sp.get("q") ?? "";
  const [text, setText] = useState(fromUrl);
  const [answers, setAnswers] = useState<Answers>(NONE);
  const [navigating, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const live = useRef(false);
  const { result, pending } = useSmartParse({ ws, page, text, client, vocab });
  const fromProfile = useProfileChips(ws, page, profile);

  const go = (r: ParseResult, a: Answers) => {
    const chips = [...r.chips.filter((c) => !a.gone.includes(c.id)), ...a.chips];
    let keywords = r.keywords;
    for (const w of a.words) keywords = withoutWords(keywords, w);
    const base = target ? new URLSearchParams() : new URLSearchParams(sp.toString());
    const next = applyToParams(page, base, r.text, chips, keywords);
    const href = `${target ?? path}${next.size ? `?${next}` : ""}`;
    if (target && !r.text.trim()) return;
    start(() => (target ? router.push(href) : router.replace(href, { scroll: false })));
  };

  // A later reading for the same words (meaning, the model) is applied when its parameters differ.
  const applied = useRef<string>("");
  useEffect(() => {
    if (!live.current || target || result.text !== text) return;
    const key = JSON.stringify(toParams(page, text, result.chips, result.keywords));
    if (key === applied.current) return;
    applied.current = key;
    go(result, answers);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  const change = (t: string) => {
    live.current = true;
    setText(t);
    setAnswers(NONE);
    clearTimeout(timer.current);
    if (target) return;
    timer.current = setTimeout(() => {
      const r = parseCached(t, { page, vocab });
      applied.current = JSON.stringify(toParams(page, t, r.chips, r.keywords));
      go(r, NONE);
    }, debounceMs);
  };

  // Chips whose parameters are in the address (the filters popover may have changed them since).
  const current = result.text === text ? result : parseCached(text, { page, vocab });
  const inForce = (c: Chip) =>
    target ||
    Object.entries(toParams(page, text, [c], "")).every(([k, v]) => k === "q" || sp.get(k) === v || (sp.get(k) ?? "").split(",").includes(v) || (sp.get(k) ?? "").split(",").some((x) => v.split(",").includes(x)));
  const chips = [...current.chips.filter((c) => !answers.gone.includes(c.id)), ...answers.chips].filter(inForce);
  let keywords = target ? current.keywords : (sp.get("q") ?? "");
  if (target) for (const w of answers.words) keywords = withoutWords(keywords, w);
  const open = current.ambiguities.filter((x) => !answers.ids.includes(x.id));

  const act = (a: Answers) => {
    setAnswers(a);
    if (!target) go(current, a);
  };

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
    <SmartSearchBox
      value={text}
      onChange={change}
      onSubmit={() => {
        clearTimeout(timer.current);
        live.current = true;
        go(current, answers);
      }}
      label={label}
      placeholder={placeholder}
      chips={chips}
      keywords={keywords}
      ambiguities={open}
      notes={current.notes}
      pending={pending || navigating}
      onRemoveChip={(c) => act({ ...answers, gone: [...answers.gone, c.id], chips: answers.chips.filter((x) => x.id !== c.id) })}
      onEditChip={(c, next) => act({ ...answers, gone: [...answers.gone, c.id], chips: [...answers.chips.filter((x) => x.id !== c.id), next] })}
      onChoose={(q: Ambiguity, ch: Choice) => act({ ...answers, ids: [...answers.ids, q.id], chips: [...answers.chips, ...ch.chips], words: ch.chips.length ? [...answers.words, q.text] : answers.words })}
    />
    <ProfileChipsRow
      chips={fromProfile}
      inForce={(c) => chips.some((x) => x.id === c.id) || (!target && Object.entries(toParams(page, "", [c], "")).every(([k, v]) => k === "q" || sp.get(k) === v))}
      onAdd={(add) => {
        live.current = true;
        act({ ...answers, chips: [...answers.chips.filter((x) => !add.some((a) => a.field === x.field)), ...add] });
      }}
    />
    </div>
  );
}
