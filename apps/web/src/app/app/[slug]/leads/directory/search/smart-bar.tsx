"use client";

// Leads › Find's search box, reading plain language (docs/intelligence-reference.md
// "Search"): "VPs of sales at logistics companies in Germany" becomes the
// filters Seniority VP, Department Sales, Industry Transportation/Logistics,
// Country Germany, shown as chips under the box and in the filter panel.
// The rules apply as you type (the keyword search never waits); the Mac's
// meaning and model readings land a moment later. Chips the panel has since
// taken off stop showing; chips taken off here stay off for this text.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { applyToDirectory, inDirectory, parseCached, removeFromDirectory, restoreChip, storeChip, type Ambiguity, type Chip, type Choice, type ParseResult } from "@climbos/leads/search";
import { SmartSearchBox } from "@/components/smart-search/smart-search-box";
import { ProfileChipsRow, useProfileChips } from "@/components/smart-search/profile-chips";
import type { ProfileChips } from "@climbos/leads/business-profile";
import { normaliseFilters, type DirectorySearchFilters } from "@/lib/directory-search";
import { useSmartParse, withoutWords, type SmartClient } from "@/lib/smart-search";

type Answers = { chips: Chip[]; words: string[]; ids: string[]; gone: string[] };
const NONE: Answers = { chips: [], words: [], ids: [], gone: [] };
const keyOf = (c: Chip) => JSON.stringify(storeChip(c));

/** A pasted email address or LinkedIn profile link: the engine looks that person up exactly, so it's kept whole. */

/** Profile chips offered but not applied when the search opens (see the effect in SmartBar). */
const AUTO_SKIP = new Set<string>(["industry", "employees", "revenue"]);

export function isExactKey(t: string): boolean {
  const s = t.trim();
  return /^(mailto:)?[^@\s]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s) || /^(https?:\/\/)?([a-z]+\.)?linkedin\.com\/in\/[^\s/?#]{2,}\S*$/i.test(s);
}

export function FindSmartBar({
  ws,
  filters,
  onFilters,
  onCommit,
  smart,
  profile,
  children,
}: {
  ws: string;
  filters: DirectorySearchFilters;
  /** Filters changed while typing (they wait for the pause before searching). */
  onFilters: (f: DirectorySearchFilters) => void;
  /** Filters changed by a click (searched straight away). */
  onCommit: (f: DirectorySearchFilters) => void;
  smart: SmartClient;
  /** The business profile's default chips (tests pass them; else read in the window). */
  profile?: ProfileChips | null;
  children?: ReactNode;
}) {
  const own = filters.smart?.text ?? filters.keywords ?? "";
  const [text, setText] = useState(own);
  const [answers, setAnswers] = useState<Answers>(NONE);
  // Back, forward, a saved search or a cleared filter: the box follows the filters.
  const [produced, setProduced] = useState(own);
  if (own !== produced && own !== text) {
    setProduced(own);
    setText(own);
    setAnswers(NONE);
  }

  const { result, pending } = useSmartParse({ ws, page: "find", text, client: smart });

  const build = (r: ParseResult, a: Answers): DirectorySearchFilters => {
    const chips = [...r.chips.filter((c) => !a.gone.includes(keyOf(c))), ...a.chips];
    let keywords = r.keywords;
    for (const w of a.words) keywords = withoutWords(keywords, w);
    const next = normaliseFilters(applyToDirectory(filters, { text: r.text, chips, keywords }));
    setProduced(next.smart?.text ?? next.keywords ?? "");
    return next;
  };

  // A later reading for the same words (meaning, the model): applied when it differs. Nothing is re-read until
  // the words change, so a search opened from the address or a saved search stays exactly as it was saved.
  const applied = useRef<ParseResult | null>(null);
  const live = useRef(false);
  useEffect(() => {
    if (!live.current || result.text !== text || applied.current === result || isExactKey(text)) return;
    applied.current = result;
    const next = build(result, answers);
    if (JSON.stringify(next) !== JSON.stringify(normaliseFilters(filters))) onFilters(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  const change = (t: string) => {
    live.current = true;
    setText(t);
    setAnswers(NONE);
    if (isExactKey(t)) {
      const next = normaliseFilters({ ...filters, smart: undefined, keywords: t.trim() });
      setProduced(next.keywords ?? "");
      onFilters(next);
      return;
    }
    const r = parseCached(t, { page: "find" });
    applied.current = r;
    onFilters(build(r, NONE));
  };

  const shown = useMemo(
    () => (filters.smart?.chips ?? []).filter((s) => inDirectory(filters, s)).map((s) => restoreChip(s, s.f === "title_like" ? filters.person?.titleValues : undefined)),
    [filters],
  );
  const open = result.text === text ? result.ambiguities.filter((x) => !answers.ids.includes(x.id)) : [];

  // Who buys (the business profile): the default chips when the search opens with no filters, once per visit;
  // otherwise offered under the box. Cleared chips stay cleared.
  const fromProfile = useProfileChips(ws, "find", profile);
  const addChips = (add: Chip[]) => {
    const a = { ...answers, chips: [...answers.chips.filter((x) => !add.some((c) => c.field === x.field)), ...add] };
    setAnswers(a);
    onCommit(build(result.text === text ? result : parseCached(text, { page: "find" }), a));
  };
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !fromProfile) return;
    started.current = true;
    const empty = !text.trim() && !Object.keys(normaliseFilters(filters)).length;
    // Industry, size and revenue are empty for most Directory people, so applying them by default shows nobody: they
    // stay offered under "From your profile". "Not" chips keep people with no value, so they're safe to apply.
    const all = [...fromProfile.chips.filter((c) => !AUTO_SKIP.has(c.field)), ...fromProfile.not];
    if (empty && all.length) addChips(all);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromProfile]);

  const remove = (c: Chip) => {
    const a = { ...answers, gone: [...answers.gone, keyOf(c)], chips: answers.chips.filter((x) => keyOf(x) !== keyOf(c)) };
    setAnswers(a);
    onCommit(normaliseFilters(removeFromDirectory(filters, storeChip(c))));
  };
  const edit = (c: Chip, next: Chip) => {
    const a = { ...answers, gone: [...answers.gone, keyOf(c)], chips: [...answers.chips.filter((x) => keyOf(x) !== keyOf(c)), next] };
    setAnswers(a);
    onCommit(build(result.text === text ? result : parseCached(text, { page: "find" }), a));
  };
  const choose = (q: Ambiguity, ch: Choice) => {
    const a = { ...answers, ids: [...answers.ids, q.id], chips: [...answers.chips, ...ch.chips], words: ch.chips.length ? [...answers.words, q.text] : answers.words };
    setAnswers(a);
    onCommit(build(result.text === text ? result : parseCached(text, { page: "find" }), a));
  };

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
    <SmartSearchBox
      value={text}
      onChange={change}
      onSubmit={() => onCommit(normaliseFilters(filters))}
      label="Search people in plain language, or by name, job title, company, email or LinkedIn link"
      placeholder="Try “VPs of sales at logistics companies in Germany”"
      chips={shown}
      keywords={filters.keywords ?? ""}
      ambiguities={open}
      notes={result.text === text ? result.notes : []}
      pending={pending}
      onRemoveChip={remove}
      onEditChip={edit}
      onChoose={choose}
    >
      {children}
    </SmartSearchBox>
    <ProfileChipsRow chips={fromProfile} inForce={(c) => inDirectory(filters, storeChip(c))} onAdd={addChips} />
    </div>
  );
}
