"use client";

// climbOS Directory people search in the Mac app: a keyword bar, the filter
// panel on the left, results on the right, a person sheet, saved searches
// and bulk adds. The filters live in the URL (shareable; back and forward
// work) and wait 300ms after the last change before searching.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAssistantSelection } from "@/lib/assistant/use-selection";
import { announceDataChanged, useDataChanged, type DataChange } from "@/lib/data-changed";
import { ManualRunButtons } from "@/components/manual-run/manual-run-buttons";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { Banner, Button, DropdownMenu, EmptyState, MenuItem, MenuLink, MenuSeparator, toast, useConfirm } from "@/components/ui";
import { buttonClass } from "@/components/ui/styles";
import { IconChevronDown, IconSearch } from "@/components/icons";
import {
  ADD_BATCH,
  ADD_MATCHING_LIMIT,
  DEFAULT_OPEN_SECTIONS,
  DEFAULT_SORT,
  SECTIONS,
  SECTION_LABEL,
  activeFilterCount,
  addMatchingBody,
  clearAll,
  clearSection,
  describeAddResult,
  facetsForSections,
  filtersFromQuery,
  filtersToQuery,
  formatCompact,
  formatNumber,
  formatNewHeld,
  formatTotal,
  normaliseFilters,
  searchBody,
  sectionCounts,
  sectionsToTry,
  type CountsResponse,
  type DirectoryClient,
  type DirectoryPerson,
  type DirectorySearchFilters,
  type FacetName,
  type LeadList,
  type PageResponse,
  type SearchResponse,
  type SectionId,
  type Sort,
} from "@/lib/directory-search";
import { FilterPanel } from "./filter-panel";
import { LiveJob, type JobEnd, type JobViewProps } from "./job-view";
import { CountBadge, CountsProgress, Sheet, ValueChip, WaitProgress } from "./parts";
import { PersonSheet } from "./person-sheet";
import { PersonAddTo, addDirectoryPersonTo, type LeadTargetActions } from "./person-add-to";
import { ResultsSkeleton, ResultsTable, sameAsDomain } from "./results-table";
import { SavedSearches } from "./saved-searches";
import { FindSmartBar } from "./smart-bar";
import { rulesOnly, type SmartClient } from "@/lib/smart-search";
import { fitIsEmpty, type DirectoryProfileAi } from "@climbos/leads/business-profile";
import { noDirectoryAi, type DirectoryAiClient } from "@/lib/directory-ai";
import { useFitOrder } from "./fit-order";
import { SuggestedSearches } from "./suggested-searches";

/** A Find search's filters as climbos_directory_enrich_now takes them (as add-matching does, without its own fields). */
function directoryFilters(ws: string, searched: Parameters<typeof addMatchingBody>[1]): Record<string, unknown> {
  const { ws: _w, max: _m, list_id: _l, ...f } = addMatchingBody(ws, searched, 1) as Record<string, unknown>;
  return f;
}

export type PeopleSearchProps = {
  ws: string;
  slug: string;
  /** Owners and editors add people and change saved searches; viewers search. */
  canEdit: boolean;
  /** Owner or Admin: Enrich may include paid lookups. */
  canPay?: boolean;
  client: DirectoryClient;
  /** Hand-picked lists people's companies can go into. */
  lists: LeadList[];
  /** Campaigns that can still take people (the person sheet's Add to campaign). */
  campaigns?: { id: string; name: string }[];
  /** The person sheet's list and campaign actions (tests pass fakes). */
  leadActions?: LeadTargetActions;
  /** People the workspace can still add this month (null: no limit). */
  remaining: number | null;
  /** The URL's query string (no "?"), and how to change it. */
  query: string;
  onQueryChange: (query: string) => void;
  JobView?: ComponentType<JobViewProps>;
  pageSize?: number;
  debounceMs?: number;
  /** Smart search's engine (the Mac app); the rules alone without it. */
  smart?: SmartClient;
  /** The business profile's facts, suggested searches and fit profile (null: the profile says nothing to search by). */
  profileAi?: DirectoryProfileAi | null;
  /** The local AI for suggestions and the fit order's meaning (the Mac app); the rules alone without it. */
  ai?: DirectoryAiClient;
};

type Loaded = { key: string; people: DirectoryPerson[]; nextCursor: string | null; tookMs: number; error: string | null };
/** The counts of one search: what came back, which facets it has, and whether more (or the exact total) are on the way. */
type Counted = { key: string; data: CountsResponse | null; facets: FacetName[]; pending: boolean; error: string | null; exactWanted: boolean };

const SORTS: (Sort & { label: string })[] = [
  { field: "relevance", dir: "desc", label: "Best match" },
  { field: "name", dir: "asc", label: "Name, A to Z" },
  { field: "name", dir: "desc", label: "Name, Z to A" },
  { field: "company", dir: "asc", label: "Company, A to Z" },
  { field: "employees", dir: "desc", label: "Most employees" },
  { field: "employees", dir: "asc", label: "Fewest employees" },
  { field: "revenue", dir: "desc", label: "Highest revenue" },
  { field: "revenue", dir: "asc", label: "Lowest revenue" },
  { field: "updated", dir: "desc", label: "Recently updated" },
];

const fitKey = (ws: string) => `climbos:directory-fit-order:${ws}`;

const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");
const lower = (s: string) => s[0].toLowerCase() + s.slice(1);

function searchStages(f: DirectorySearchFilters): string[] {
  return [
    f.keywords ? `Matching "${f.keywords}" against names, titles and companies` : "Matching people to your filters",
    "Loading the first page (the counts follow)",
  ];
}

export function PeopleSearch({ ws, slug, canEdit, canPay = false, client, lists, campaigns = [], leadActions, remaining, query, onQueryChange, JobView = LiveJob, pageSize = 25, debounceMs = 300, smart = rulesOnly, profileAi = null, ai = noDirectoryAi }: PeopleSearchProps) {
  const confirm = useConfirm();
  const router = useRouter();

  // ---- Filters: edited here, then written to the URL after a pause ----
  // The URL in its canonical form, so equivalent URLs don't search twice or add history.
  const current = useMemo(() => filtersToQuery(filtersFromQuery(query)), [query]);
  const [filters, setFilters] = useState(() => filtersFromQuery(query));
  const [seen, setSeen] = useState(current);
  // Every query we've written that the URL hasn't caught up with yet, oldest
  // first. URL updates land late and can arrive after a newer push, so one
  // of ours never overwrites what's being typed.
  const [pushed, setPushed] = useState<string[]>([]);
  if (current !== seen) {
    setSeen(current);
    const ours = pushed.lastIndexOf(current);
    if (ours >= 0) setPushed(pushed.slice(ours + 1));
    else {
      // Back, forward or a link: the URL wins over what's being edited.
      setPushed([]);
      setFilters(filtersFromQuery(current));
    }
  }
  const push = useCallback(
    (q: string) => {
      setPushed((p) => [...p, q]);
      onQueryChange(q);
    },
    [onQueryChange],
  );
  const draft = filtersToQuery(filters);
  // Compared with our latest push, not the URL, so a late URL update doesn't push again.
  const latest = pushed.at(-1) ?? current;
  useEffect(() => {
    if (draft === latest) return;
    const t = setTimeout(() => push(draft), debounceMs);
    return () => clearTimeout(t);
  }, [draft, latest, push, debounceMs]);

  const edit = (next: DirectorySearchFilters) => setFilters(normaliseFilters(next));
  // An alert's link (?saved=<id>&new=<from>-<to>): open that saved search's filters with the range, once.
  const savedId = useMemo(() => new URLSearchParams(query).get("saved"), [query]);
  const [openedSaved, setOpenedSaved] = useState<string | null>(null);
  useEffect(() => {
    if (!savedId || openedSaved === savedId) return;
    setOpenedSaved(savedId);
    const range = filtersFromQuery(query).newIds;
    client.listSaved(ws).then(
      (rows) => {
        const s = rows.find((r) => r.id === savedId);
        if (s) commitRef.current({ ...s.filters, ...(range ? { newIds: range } : {}) });
      },
      () => {},
    );
  }, [savedId, openedSaved, query, client, ws]);
  /** Changes that don't need the pause (saved search, sort, a removed tag). */
  const commit = (next: DirectorySearchFilters) => {
    const f = normaliseFilters(next);
    const q = filtersToQuery(f);
    setFilters(f);
    if (q !== (pushed.at(-1) ?? current)) push(q);
  };
  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  });

  // ---- Search: runs for each URL. The page first, then the counts (total, leads held, the open sections' facets) ----
  const [nonce, setNonce] = useState(0);
  const key = `${nonce}|${current}`;
  // This screen's id: the Mac app stops an older request of ours still running when a newer one starts.
  const [session] = useState(() => `find-${Math.random().toString(36).slice(2, 10)}`);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // Whether the Directory has anyone at all: known from any unfiltered
  // search, otherwise asked once a filtered search finds nobody, so an empty
  // Directory says so instead of suggesting filters to remove.
  const [hasPeople, setHasPeople] = useState<boolean | null>(null);
  // The next page, fetched once the counts are in, so "Load more" is instant.
  const prefetch = useRef<{ key: string; cursor: string; page: Promise<PageResponse> } | null>(null);
  useEffect(() => {
    const k = `${nonce}|${current}`;
    const ctrl = new AbortController();
    const f = filtersFromQuery(current);
    client.searchPage({ ...searchBody(ws, f, { limit: pageSize, facets: [] }), session }, ctrl.signal).then(
      (page) => {
        setLoaded({ key: k, people: page.people, nextCursor: page.nextCursor, tookMs: page.tookMs, error: null });
        if (!activeFilterCount(f)) setHasPeople(page.people.length > 0 || !!page.nextCursor);
      },
      (e) => {
        if (!ctrl.signal.aborted) setLoaded({ key: k, people: [], nextCursor: null, tookMs: 0, error: message(e) });
      },
    );
    return () => ctrl.abort();
  }, [client, ws, pageSize, current, nonce, session]);
  const loading = loaded?.key !== key;
  const searched = useMemo(() => filtersFromQuery(current), [current]);
  const people = loaded?.people ?? [];

  // Counts only for the filter sections that are open; opening one fetches its counts then.
  const [openSections, setOpenSections] = useState<Set<SectionId>>(() => new Set([...DEFAULT_OPEN_SECTIONS, ...SECTIONS.filter((s) => sectionCounts(filters)[s] > 0)]));
  const filterCounts = sectionCounts(filters);
  const [prevCounts, setPrevCounts] = useState(filterCounts);
  if (SECTIONS.some((s) => filterCounts[s] !== prevCounts[s])) {
    // A section that gains filters from elsewhere (a saved search, back, a link) opens to show them.
    setPrevCounts(filterCounts);
    const gained = SECTIONS.filter((s) => filterCounts[s] > 0 && prevCounts[s] === 0 && !openSections.has(s));
    if (gained.length) setOpenSections(new Set([...openSections, ...gained]));
  }
  const setSectionOpen = useCallback((s: SectionId, open: boolean) => setOpenSections((cur) => (cur.has(s) === open ? cur : new Set(open ? [...cur, s] : [...cur].filter((x) => x !== s)))), []);
  const wanted = useMemo(() => facetsForSections(openSections), [openSections]);

  const [counted, setCounted] = useState<Counted | null>(null);
  const [countsTry, setCountsTry] = useState(0);
  const pageReady = !loading && !loaded?.error;
  // The facets still missing for this search ("" when none): asked for together, the total with them.
  const haveFacets = counted?.key === key ? counted.facets : [];
  const missing = wanted.filter((f) => !haveFacets.includes(f));
  const countsKey = pageReady && (counted?.key !== key || missing.length > 0 || counted.exactWanted) ? `${key}#${missing.join(",")}#${counted?.key === key && counted.exactWanted ? "exact" : ""}#${countsTry}` : "";
  useEffect(() => {
    if (!countsKey) return;
    const [k, list, exact] = countsKey.split("#");
    const facets = (list ? list.split(",") : []) as FacetName[];
    const ctrl = new AbortController();
    const f = filtersFromQuery(current);
    setCounted((c) => (c && c.key === k ? { ...c, pending: true, error: null } : { key: k, data: null, facets: [], pending: true, error: null, exactWanted: false }));
    client.searchCounts({ ...searchBody(ws, f, { limit: pageSize, facets }), session, ...(exact ? { exact: true } : {}) }, ctrl.signal).then(
      (r) =>
        setCounted((c) => {
          const same = c && c.key === k && c.data;
          const data: CountsResponse = same ? { ...r, facets: { ...c.data!.facets, ...r.facets } } : r;
          return { key: k, data, facets: [...new Set([...(same ? c.facets : []), ...facets])], pending: false, error: null, exactWanted: false };
        }),
      (e) => {
        if (!ctrl.signal.aborted) setCounted((c) => (c && c.key === k ? { ...c, pending: false, error: message(e), exactWanted: false } : c));
      },
    );
    return () => ctrl.abort();
  }, [countsKey, client, ws, pageSize, current, session]);
  const counts = counted?.key === key ? counted : null;
  const countsPending = !loading && !loaded?.error && (!counts?.data || counts.pending);
  // The search as before: the page with its counts (null until the counts are in).
  const data: SearchResponse | null = counts?.data && !loading ? { ...counts.data, people, nextCursor: loaded?.nextCursor ?? null, tookMs: loaded?.tookMs ?? 0 } : null;
  const exactCount = () => setCounted((c) => (c && c.key === key ? { ...c, exactWanted: true } : c));

  // Once the counts are in: the next page, ready for "Load more".
  const nextCursor = loaded?.nextCursor ?? null;
  const countsDone = !!counts?.data && !counts.pending;
  useEffect(() => {
    if (!countsDone || !nextCursor || loaded?.key !== key) return;
    if (prefetch.current?.key === key && prefetch.current.cursor === nextCursor) return;
    const page = client.searchPage({ ...searchBody(ws, searched, { cursor: nextCursor, limit: pageSize, facets: [] }) });
    page.catch(() => undefined);
    prefetch.current = { key, cursor: nextCursor, page };
  }, [countsDone, nextCursor, key, loaded?.key, client, ws, searched, pageSize]);
  // ---- Best fit: the shown pages ordered by fit to the business profile (fit-order.ts), saved per workspace ----
  const canFit = !!profileAi && !fitIsEmpty(profileAi.fit);
  const [fitPref, setFitPref] = useState(true);
  useEffect(() => {
    try {
      const v = window.localStorage.getItem(fitKey(ws));
      if (v !== null) queueMicrotask(() => setFitPref(v === "1"));
    } catch {
      // Storage off: the default stands.
    }
  }, [ws]);
  const saveFitPref = (on: boolean) => {
    setFitPref(on);
    try {
      window.localStorage.setItem(fitKey(ws), on ? "1" : "0");
    } catch {
      // Storage off: this visit only.
    }
  };
  const plainSort = (searched.sort ?? DEFAULT_SORT).field === DEFAULT_SORT.field;
  const fitOrder = useFitOrder({ ws, ai, fit: profileAi?.fit ?? null, people, pageSize, on: canFit && fitPref && plainSort });
  const shown = fitOrder.order;

  const filtered = activeFilterCount(searched) > 0;
  const noneFound = !!loaded && !loaded.error && !loading && people.length === 0;
  const checkEmpty = noneFound && filtered && hasPeople !== true;
  useEffect(() => {
    if (!checkEmpty) return;
    const ctrl = new AbortController();
    client.searchPage(searchBody(ws, {}, { limit: 1, facets: [] }), ctrl.signal).then(
      (r) => setHasPeople(r.people.length > 0),
      () => {
        if (!ctrl.signal.aborted) setHasPeople(true);
      },
    );
    return () => ctrl.abort();
  }, [checkEmpty, client, ws]);
  const directoryEmpty = hasPeople === false;

  const [more, setMore] = useState<{ key: string; error: string | null } | null>(null);
  const loadingMore = !!more && more.key === loaded?.key && !more.error;
  const loadMore = async () => {
    if (!loaded?.nextCursor || loadingMore) return;
    const k = loaded.key;
    setMore({ key: k, error: null });
    try {
      const ready = prefetch.current?.key === k && prefetch.current.cursor === loaded.nextCursor ? prefetch.current.page : null;
      const page = await (ready ?? client.searchPage(searchBody(ws, searched, { cursor: loaded.nextCursor, limit: pageSize, facets: [] }))).catch((e) => {
        // A failed prefetch is asked again, once.
        if (ready) return client.searchPage(searchBody(ws, searched, { cursor: loaded.nextCursor, limit: pageSize, facets: [] }));
        throw e;
      });
      prefetch.current = null;
      setLoaded((l) => {
        if (!l || l.key !== k) return l;
        const have = new Set(l.people.map((p) => p.id));
        return { ...l, people: [...l.people, ...page.people.filter((p) => !have.has(p.id))], nextCursor: page.nextCursor };
      });
      setMore(null);
    } catch (e) {
      setMore({ key: k, error: message(e) });
    }
  };

  const [sheetPick, setSheet] = useState<DirectoryPerson | null>(null);
  // The sheet shows the person as last loaded: the results after a reload, or the person read again by id.
  const [sheetFresh, setSheetFresh] = useState<DirectoryPerson | null>(null);
  const sheet = sheetPick ? (people.find((x) => x.id === sheetPick.id) ?? (sheetFresh?.id === sheetPick.id ? sheetFresh : sheetPick)) : null;
  const [decidingLinkedIn, setDecidingLinkedIn] = useState<"accept" | "reject" | null>(null);

  // ---- After an action: reload what's shown, in place (docs/action-results.md) ----
  // Enrich, a LinkedIn decision, sync from a teammate or any refresh: the rows already loaded and the open
  // sheet are read again, without a reload, keeping the page and the selection.
  const reloadShown = useCallback(
    async (change: DataChange) => {
      const l = loaded;
      if (!l || l.error) return;
      const f = filtersFromQuery(current);
      try {
        const limit = Math.min(Math.max(l.people.length, pageSize), 100);
        const fresh = await client.searchPage(searchBody(ws, f, { limit, facets: [] }));
        setLoaded((cur) => (cur && cur.key === l.key ? { ...cur, people: fresh.people, nextCursor: fresh.nextCursor } : cur));
        prefetch.current = null;
        // Then the total and the open sections' counts follow the change too.
        const have = counted?.key === l.key ? counted.facets : [];
        if (have.length || counted?.key === l.key) {
          void client.searchCounts(searchBody(ws, f, { limit, facets: have })).then(
            (r) => setCounted((c) => (c && c.key === l.key ? { ...c, data: r, pending: false, error: null } : c)),
            () => undefined,
          );
        }
        // The open person may no longer match the search (say "No LinkedIn" after one was saved): read them by id.
        const open = sheetPick?.id;
        if (open && !fresh.people.some((x) => x.id === open) && (!change.directoryPersonIds || change.directoryPersonIds.includes(open))) {
          const one = await client.searchPage({ ws, ids: [open], limit: 1, facets: [], cursor: null, sort: DEFAULT_SORT });
          if (one.people[0]) setSheetFresh(one.people[0]);
        }
      } catch {
        // What's on screen stays; the next change or search reads again.
      }
    },
    [loaded, counted, current, pageSize, client, ws, sheetPick],
  );
  useDataChanged((change) => void reloadShown(change));

  const decideLinkedIn = async (decision: "accept" | "reject") => {
    const p = sheet;
    if (!p?.linkedin_candidate) return;
    setDecidingLinkedIn(decision);
    try {
      await client.decideLinkedIn(ws, p.id, p.linkedin_candidate.url, decision);
      toast(decision === "accept" ? "LinkedIn saved." : "Possible LinkedIn rejected.", { tone: "success" });
      announceDataChanged({ source: "directory-edit", directoryPersonIds: [p.id] });
    } catch (e) {
      toast(message(e), { tone: "error" });
    } finally {
      setDecidingLinkedIn(null);
    }
  };

  // ---- Company names: read the company's website when it's known only by its domain ----
  const [findingName, setFindingName] = useState<string | null>(null);
  const findCompanyName = async (p: DirectoryPerson, quiet = false) => {
    const domain = p.company?.domain;
    if (!domain || !client.findCompanyName || !canEdit) return;
    if (!quiet) setFindingName(domain);
    try {
      const r = await client.findCompanyName(ws, domain, quiet);
      if (!quiet) toast(r.message, { tone: r.outcome === "found" ? "success" : "neutral" });
      // Everywhere at once: every row at this company, the open sheet and the leads pages read again.
      if (r.outcome === "found" || r.outcome === "guess" || !quiet) {
        announceDataChanged({ source: "directory-edit", directoryPersonIds: people.filter((x) => x.company?.domain === domain).map((x) => x.id).concat(p.id) });
        if (r.workspace > 0) router.refresh();
      }
    } catch (e) {
      if (!quiet) toast(message(e), { tone: "error" });
    } finally {
      if (!quiet) setFindingName(null);
    }
  };

  // ---- Selection ----
  const [picked, setPicked] = useState<Map<number, DirectoryPerson>>(() => new Map());
  const [allKey, setAllKey] = useState<string | null>(null);
  const allMatching = canEdit && allKey === current && !!data && !loading;
  const [added, setAdded] = useState<Set<number>>(() => new Set());
  const inLeads = useCallback((p: DirectoryPerson) => p.in_workspace || added.has(p.id), [added]);
  const selectable = people.filter((p) => !inLeads(p));
  const allOnPage = allMatching || (selectable.length > 0 && selectable.every((p) => picked.has(p.id)));
  const someOnPage = selectable.some((p) => picked.has(p.id));
  const selectedCount = allMatching ? (data?.total ?? 0) : picked.size;
  // What the assistant means by "these" and "the selected ones".
  useAssistantSelection("person", people.map((p) => String(p.id)), [...picked.keys()].map(String));

  const toggle = (p: DirectoryPerson, on: boolean) => {
    setPicked((cur) => {
      // Unticking one person ends "all matching" and keeps the rest shown.
      const next = new Map(allMatching ? selectable.map((s) => [s.id, s] as const) : cur);
      if (on) next.set(p.id, p);
      else next.delete(p.id);
      return next;
    });
    if (allMatching) setAllKey(null);
  };
  const togglePage = (on: boolean) => {
    setAllKey(null);
    setPicked((cur) => {
      const next = new Map(cur);
      for (const p of selectable) {
        if (on) next.set(p.id, p);
        else next.delete(p.id);
      }
      return next;
    });
  };
  const clearSelection = () => {
    setPicked(new Map());
    setAllKey(null);
  };

  // ---- Adding ----
  const [adding, setAdding] = useState<{ done: number; total: number; label: string } | null>(null);
  const [starting, setStarting] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [job, setJob] = useState<{ id: string; title: string; failed?: string } | null>(null);

  const addPeople = async (who: DirectoryPerson[], list?: LeadList) => {
    const ids = who.filter((p) => !inLeads(p)).map((p) => p.id);
    setBulkError(null);
    if (!ids.length) {
      toast("They're already in your leads.");
      return;
    }
    setAdding({ done: 0, total: ids.length, label: list ? `Adding them to your leads and to "${list.name}"` : "Adding them to your leads" });
    const sum = { added: 0, already: 0, skipped: 0, limited: 0 };
    let listAdded = 0;
    const nowIn: number[] = [];
    try {
      for (let i = 0; i < ids.length; i += ADD_BATCH) {
        const chunk = ids.slice(i, i + ADD_BATCH);
        const r = list ? await client.addToList(ws, chunk, list) : { ...(await client.addToLeads(ws, chunk)), listAdded: 0 };
        sum.added += r.result.added;
        sum.already += r.result.already;
        sum.skipped += r.result.skipped;
        sum.limited += r.result.limited;
        nowIn.push(...r.added);
        listAdded += r.listAdded;
        setAdding((a) => (a ? { ...a, done: Math.min(ids.length, i + chunk.length) } : a));
      }
      setAdded((s) => new Set([...s, ...nowIn]));
      setPicked((cur) => {
        const next = new Map(cur);
        for (const id of nowIn) next.delete(id);
        return next;
      });
      const listNote = list ? ` ${formatNumber(listAdded)} ${listAdded === 1 ? "company" : "companies"} added to "${list.name}".` : "";
      toast(describeAddResult(sum) + listNote, { tone: "success" });
    } catch (e) {
      // People added before the failure stay marked.
      if (nowIn.length) setAdded((s) => new Set([...s, ...nowIn]));
      setBulkError(message(e));
    } finally {
      setAdding(null);
    }
  };

  const addAllMatching = async (list?: LeadList) => {
    if (!data) return;
    setBulkError(null);
    const cap = Math.min(data.total, ADD_MATCHING_LIMIT, remaining ?? Number.POSITIVE_INFINITY);
    if (cap <= 0) {
      setBulkError("Your workspace has reached this month's Directory limit.");
      return;
    }
    const everyone = cap >= data.total;
    const howMany = everyone ? (data.totalIsEstimate ? `about ${formatCompact(data.total)}` : formatNumber(data.total)) : `the first ${formatNumber(cap)}`;
    const ok = await confirm({
      title: `Add ${howMany} ${cap === 1 ? "person" : "people"} to ${list ? `"${list.name}"` : "your leads"}?`,
      body: `${everyone ? "Everyone who matches this search" : `${formatNumber(cap)} of the people who match, best matches first,`} will join your leads${list ? ", and their companies the list" : ""}. It runs in the background, so you can keep searching.${
        !everyone ? ` One go adds at most ${formatNumber(Math.min(ADD_MATCHING_LIMIT, remaining ?? ADD_MATCHING_LIMIT))}.` : ""
      }`,
      confirmLabel: list ? "Add to list" : "Add to my leads",
    });
    if (!ok) return;
    setStarting(true);
    try {
      const r = await client.addMatching(addMatchingBody(ws, searched, cap, list?.id));
      setJob({ id: r.job_request_id, title: `Adding ${howMany} people to ${list ? `"${list.name}"` : "your leads"}` });
      clearSelection();
    } catch (e) {
      setBulkError(message(e));
    } finally {
      setStarting(false);
    }
  };

  const onJobEnd = useCallback((end: JobEnd) => {
    if (end.ok) {
      const r = (end.result ?? {}) as Partial<{ added: number; already: number; skipped: number; limited: number }>;
      toast(typeof r.added === "number" ? describeAddResult({ added: r.added, already: r.already ?? 0, skipped: r.skipped ?? 0, limited: r.limited ?? 0 }) : "Added them to your leads.", { tone: "success" });
      setJob(null);
      setNonce((n) => n + 1);
    } else {
      setJob((j) => (j ? { ...j, failed: end.error } : j));
    }
  }, []);

  // ---- Sheets ----
  const [filtersOpen, setFiltersOpen] = useState(false);

  const active = activeFilterCount(filters);
  const sort = filters.sort ?? DEFAULT_SORT;
  const sortLabel = fitOrder.active ? "Best fit" : (SORTS.find((s) => s.field === sort.field && s.dir === sort.dir)?.label ?? "Best match");
  // The facets as last counted for this search (the previous search's while the new page loads: no flicker).
  const facets = counted?.data?.facets ?? {};
  const busyAdding = !!adding || starting;
  const listsHref = `/app/${slug}/leads/lists`;

  const listMenu = (onPick: (l: LeadList) => void) => (
    <DropdownMenu
      side="top"
      trigger={
        <button type="button" className={buttonClass("secondary", "sm")} disabled={busyAdding}>
          Add to list <IconChevronDown className="size-4 text-fg-3" />
        </button>
      }
    >
      {lists.length ? (
        lists.map((l) => (
          <MenuItem key={l.id} onClick={() => onPick(l)}>
            {l.name}
          </MenuItem>
        ))
      ) : (
        <MenuItem disabled>No hand-picked lists yet</MenuItem>
      )}
      <MenuSeparator />
      <MenuLink href={listsHref}>Manage lists</MenuLink>
    </DropdownMenu>
  );

  const panel = <FilterPanel filters={filters} onChange={edit} facets={facets} open={openSections} onOpenChange={setSectionOpen} />;

  return (
    <div className="flex min-w-0 flex-col gap-4 p-gutter">
      {/* The plain-language search (smart-bar.tsx), saved searches and, on narrow screens, the filters button */}
      <FindSmartBar ws={ws} filters={filters} onFilters={setFilters} onCommit={commit} smart={smart}>
        <Button type="button" variant="secondary" className="lg:hidden" onClick={() => setFiltersOpen(true)}>
          Filters {active ? <CountBadge label={`${active} active`}>{active}</CountBadge> : null}
        </Button>
        <SavedSearches ws={ws} client={client} canEdit={canEdit} filters={filters} onOpenSearch={(s) => commit({ ...s.filters })} />
      </FindSmartBar>

      {/* A saved search's alert: only the people new since it last ran (G9) */}
      {filters.newIds ? (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-chip bg-sage-soft px-3 py-2 text-meta">
          <span className="min-w-0 flex-1">Only the people new since the alert ran.</span>
          <Button type="button" size="sm" variant="secondary" onClick={() => commit({ ...filters, newIds: undefined })}>
            Show everyone
          </Button>
        </div>
      ) : null}

      {/* Ready searches from who the team sells to, when nothing is searched yet */}
      {!active ? <SuggestedSearches ws={ws} slug={slug} profile={profileAi} ai={ai} onApply={(s) => commit({ ...filtersFromQuery(s.query), ...(filters.sort ? { sort: filters.sort } : {}) })} /> : null}

      {/* Active filters as removable tags when the panel is folded away */}
      {active ? (
        <div className="flex flex-wrap gap-1.5 lg:hidden" aria-label="Active filters">
          {filters.keywords ? (
            <ValueChip removeLabel="Clear the keywords" onRemove={() => commit({ ...filters, keywords: undefined })}>
              &ldquo;{filters.keywords}&rdquo;
            </ValueChip>
          ) : null}
          {SECTIONS.filter((s) => filterCounts[s]).map((s) => (
            <ValueChip key={s} removeLabel={`Clear ${SECTION_LABEL[s].toLowerCase()}`} onRemove={() => commit(clearSection(filters, s))}>
              {SECTION_LABEL[s]} ({filterCounts[s]})
            </ValueChip>
          ))}
        </div>
      ) : null}

      <div className="flex min-w-0 items-start gap-6">
        <aside className="sticky top-4 hidden max-h-[calc(100dvh-2rem)] w-64 shrink-0 overflow-y-auto pb-4 lg:block" aria-label="Search filters">
          {panel}
        </aside>

        <section className="flex min-w-0 flex-1 flex-col gap-3" aria-label="Results">
          {/* Total, timing, monthly allowance and sort */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="flex min-w-0 flex-col">
              <h2 aria-live="polite" className="text-section-title">
                {data ? formatTotal(data.total, data.totalIsEstimate) : loading ? "Searching the Directory" : countsPending ? "Counting people" : "No results"}
              </h2>
              <p className="flex min-w-0 items-center gap-1 text-meta text-fg-2">
                {countsPending && !data ? (
                  <CountsProgress pending what="Counting everyone who matches" />
                ) : (
                  <span className="truncate">
                    {[
                      data?.totalSampled ? "Estimated from a 1% sample" : null,
                      data && !loading ? formatNewHeld(data.total, data.held, data.totalIsEstimate) : null,
                      !loading && loaded && !loaded.error ? `Found in ${(loaded.tookMs / 1000).toFixed(2)} s` : null,
                      fitOrder.active && fitOrder.ms !== null && !loading ? `sorted by fit in ${(fitOrder.ms / 1000).toFixed(2)} s` : null,
                      remaining !== null ? `You can add ${formatNumber(remaining)} more this month` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "Business people from public sources"}
                  </span>
                )}
                {data?.totalSampled && !counts?.pending ? (
                  <button type="button" onClick={exactCount} className="shrink-0 rounded-chip px-1 font-medium text-sage hover:underline">
                    Exact count
                  </button>
                ) : null}
                {data && counts?.pending ? <CountsProgress pending what={counts.exactWanted ? "Counting exactly" : "Counting"} /> : null}
                {counts?.error && !counts.pending ? (
                  <span role="alert" className="shrink-0 text-red">
                    Counts didn&rsquo;t load.{" "}
                    <button type="button" className="font-medium hover:underline" onClick={() => setCountsTry((n) => n + 1)}>
                      Try again
                    </button>
                  </span>
                ) : null}
              </p>
            </div>
            <DropdownMenu
              align="end"
              trigger={
                <button type="button" className={buttonClass("secondary", "sm")} aria-label={`Sort: ${sortLabel}`}>
                  Sort: {sortLabel} <IconChevronDown className="size-4 text-fg-3" />
                </button>
              }
            >
              {canFit ? (
                <MenuItem
                  onClick={() => {
                    saveFitPref(true);
                    commit({ ...filters, sort: undefined });
                  }}
                >
                  Best fit for your buyers
                </MenuItem>
              ) : null}
              {SORTS.map((s) => (
                <MenuItem
                  key={`${s.field}.${s.dir}`}
                  onClick={() => {
                    // "Best match" is the plain order: the search's own, without fit.
                    if (canFit) saveFitPref(false);
                    commit({ ...filters, sort: { field: s.field, dir: s.dir } });
                  }}
                >
                  {s.field === "relevance" && canFit ? "Best match (plain order)" : s.label}
                </MenuItem>
              ))}
            </DropdownMenu>
          </div>

          <WaitProgress pending={loading} title="Searching the Directory" stages={searchStages(searched)} expectedMs={1_500} />

          {job ? (
            <div className="flex flex-col gap-2">
              <JobView id={job.id} title={job.title} onEnd={onJobEnd} />
              {job.failed ? (
                <Button type="button" size="sm" variant="secondary" className="w-fit" onClick={() => setJob(null)}>
                  Dismiss
                </Button>
              ) : null}
            </div>
          ) : null}

          {/* "Select all N matching", Gmail and Apollo style */}
          {canEdit && data && allOnPage && people.length > 0 && (data.total > selectable.length || allMatching) ? (
            <div role="status" className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-card bg-surface-2 px-4 py-2 text-ui">
              {allMatching ? (
                <>
                  <span>All {lower(formatTotal(data.total, data.totalIsEstimate))} matching this search are selected.</span>
                  <button type="button" onClick={clearSelection} className="font-medium text-sage hover:underline">
                    Clear selection
                  </button>
                </>
              ) : (
                <>
                  <span>
                    All {formatNumber(selectable.length)} {selectable.length === 1 ? "person" : "people"} shown {selectable.length === 1 ? "is" : "are"} selected.
                  </span>
                  <button type="button" onClick={() => setAllKey(current)} className="font-medium text-sage hover:underline">
                    Select all {lower(formatTotal(data.total, data.totalIsEstimate))} matching
                  </button>
                </>
              )}
            </div>
          ) : null}

          <div className="min-w-0 overflow-hidden rounded-card border border-line bg-surface">
            {loaded?.error && !loading ? (
              <div className="p-4">
                <Banner
                  tone="bad"
                  action={
                    <Button type="button" size="sm" variant="secondary" onClick={() => setNonce((n) => n + 1)}>
                      Try again
                    </Button>
                  }
                >
                  {loaded.error}
                </Banner>
              </div>
            ) : !loaded || (loading && people.length === 0) || (noneFound && filtered && hasPeople === null) || (shown.length === 0 && people.length > 0) ? (
              <ResultsSkeleton />
            ) : people.length === 0 && !loading ? (
              <EmptyState
                kind="no-results"
                icon={<IconSearch />}
                title={directoryEmpty || !filtered ? "The Directory has no people yet" : "No one matches this search"}
                body={directoryEmpty || !filtered ? "An Owner or Admin adds them in Admin › Directory." : "Try removing one of these:"}
                action={
                  filtered && !directoryEmpty ? (
                    <>
                      {searched.keywords ? (
                        <Button type="button" variant="secondary" onClick={() => commit({ ...filters, keywords: undefined })}>
                          Remove the keywords
                        </Button>
                      ) : null}
                      {sectionsToTry(searched, searched.keywords ? 2 : 3).map((s) => (
                        <Button key={s} type="button" variant="secondary" onClick={() => commit(clearSection(filters, s))}>
                          Remove {SECTION_LABEL[s].toLowerCase()}
                        </Button>
                      ))}
                      <Button type="button" variant="ghost" onClick={() => commit(clearAll(filters))}>
                        Clear all filters
                      </Button>
                    </>
                  ) : null
                }
              />
            ) : (
              <ResultsTable
                people={shown}
                reasonOf={fitOrder.active ? (p) => fitOrder.fits.get(p.id)?.why || undefined : undefined}
                canSelect={canEdit}
                isSelected={(id) => allMatching || picked.has(id)}
                onToggle={toggle}
                allOnPage={allOnPage}
                someOnPage={someOnPage}
                onTogglePage={togglePage}
                onOpen={setSheet}
                inLeads={inLeads}
                busy={loading}
              />
            )}
          </div>

          {loaded?.nextCursor && !loading ? (
            <div className="flex flex-col items-center gap-2">
              <WaitProgress className="w-full max-w-sm" pending={loadingMore} title="Loading more people" stages={[`Loading the next ${pageSize} people`]} expectedMs={1_500} />
              {more?.error && more.key === loaded.key ? <p role="alert" className="text-meta text-red">{more.error}</p> : null}
              <Button type="button" variant="secondary" size="sm" pending={loadingMore || (fitOrder.waiting && shown.length > 0)} onClick={() => void loadMore()}>
                {more?.error ? "Try again" : "Load more"}
              </Button>
              <p className="text-meta text-fg-2">
                Showing {formatNumber(shown.length)} of {data ? lower(formatTotal(data.total, data.totalIsEstimate)) : "them"}
              </p>
            </div>
          ) : null}

          {/* The bulk bar slides in once someone is selected */}
          {canEdit && (selectedCount > 0 || busyAdding || bulkError) ? (
            <div role="region" aria-label="Selected people" className="sticky bottom-3 z-10 flex flex-col gap-2 rounded-card border border-line bg-surface px-4 py-3 shadow-md">
              <div className="flex flex-wrap items-center gap-2">
                <span className="tnum mr-auto text-ui font-medium">
                  {allMatching && data ? `All ${lower(formatTotal(data.total, data.totalIsEstimate))} selected` : `${formatNumber(selectedCount)} selected`}
                </span>
                <Button type="button" size="sm" pending={busyAdding} disabled={!selectedCount} onClick={() => void (allMatching ? addAllMatching() : addPeople([...picked.values()]))}>
                  Add to my leads
                </Button>
                {listMenu((l) => void (allMatching ? addAllMatching(l) : addPeople([...picked.values()], l)))}
                {/* Enrich updates the Directory records themselves (the whole team sees it); it doesn't add them to leads. */}
                <ManualRunButtons
                  slug={slug}
                  kinds={["enrich"]}
                  target={allMatching ? { directory_filters: directoryFilters(ws, searched) } : { person_ids: [...picked.keys()] }}
                  what={allMatching && data ? `all ${lower(formatTotal(data.total, data.totalIsEstimate))} matching` : `${formatNumber(selectedCount)} ${selectedCount === 1 ? "person" : "people"}`}
                  count={allMatching ? (data?.total ?? null) : picked.size}
                  canPay={canPay}
                  // The selection's right-click menu in the Mac app: the bar's Add, Enrich and Clear.
                  contextMenu={{
                    kind: "bulk",
                    label: "Actions for the selected people",
                    before: (
                      <MenuItem disabled={!selectedCount || busyAdding} onClick={() => void (allMatching ? addAllMatching() : addPeople([...picked.values()]))}>
                        Add to my leads
                      </MenuItem>
                    ),
                    after: <MenuItem onClick={clearSelection}>Clear selection</MenuItem>,
                  }}
                />
                <Button type="button" size="sm" variant="ghost" onClick={clearSelection} disabled={busyAdding}>
                  Clear
                </Button>
              </div>
              <WaitProgress
                pending={busyAdding}
                title={adding?.label ?? "Starting to add everyone who matches"}
                stages={adding ? [`${adding.label}, ${ADD_BATCH} at a time while climbOS checks each one`] : ["Starting to add everyone who matches"]}
                percent={adding ? (adding.done / adding.total) * 100 : undefined}
                detail={adding ? `${formatNumber(adding.done)} of ${formatNumber(adding.total)}` : undefined}
              />
              {bulkError ? (
                <p role="alert" className="text-meta text-red">
                  {bulkError}
                </p>
              ) : null}
            </div>
          ) : null}
          {!canEdit ? (
            <p className="text-meta text-fg-2">
              Only people on the team can add people to your leads. <Link href={listsHref} className="text-sage hover:underline">See your lists</Link>
            </p>
          ) : null}
        </section>
      </div>

      <PersonSheet
        person={sheet}
        onOpenChange={(o) => {
          if (!o) setSheet(null);
        }}
        inLeads={sheet ? inLeads(sheet) : false}
        canAdd={canEdit}
        adding={!!adding}
        onAdd={() => sheet && void addPeople([sheet])}
        onLinkedIn={canEdit ? (d) => void decideLinkedIn(d) : undefined}
        decidingLinkedIn={decidingLinkedIn}
        onFindCompanyName={sheet && canEdit && client.findCompanyName ? () => void findCompanyName(sheet) : undefined}
        findingCompanyName={!!sheet?.company?.domain && findingName === sheet.company.domain}
        addTo={
          sheet && canEdit ? (
            <PersonAddTo
              name={sheet.full_name ?? "this person"}
              lists={lists}
              campaigns={campaigns}
              disabled={!!adding}
              onAdd={async (target, stage) => {
                const who = sheet;
                const r = await addDirectoryPersonTo({ client, ws, slug, actions: leadActions }, { id: who.id, inLeads: inLeads(who) }, target, stage, () => setAdded((s) => new Set([...s, who.id])));
                // Everywhere at once: Find's rows and sheet read this person again, and the pages' loaders (People,
                // Lists, the campaign) refresh.
                announceDataChanged({ source: "directory-add", directoryPersonIds: [who.id] });
                router.refresh();
                return r;
              }}
            />
          ) : null
        }
        extraActions={sheet && canEdit ? <ManualRunButtons slug={slug} kinds={["enrich"]} target={{ person_ids: [sheet.id] }} what={sheet.full_name ?? "this person"} count={1} canPay={canPay} /> : null}
        onCompanySearch={({ domain, name }) => {
          // A company known only by its domain gets its name looked up on the way (reusing a recent read).
          if (sheet && domain && sameAsDomain(sheet.company?.name, domain) && !sheet.company?.name_checked) void findCompanyName(sheet, true);
          setSheet(null);
          const c = filters.company ?? {};
          commit({ ...filters, company: domain ? { ...c, domains: { include: [domain] } } : { ...c, names: { include: [name ?? ""] } } });
        }}
      />

      <Sheet
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        side="left"
        width="w-[min(360px,100vw)]"
        title="Filters"
        description={data ? formatTotal(data.total, data.totalIsEstimate) : undefined}
        footer={
          <Button type="button" variant="secondary" onClick={() => setFiltersOpen(false)}>
            Show results
          </Button>
        }
      >
        <FilterPanel filters={filters} onChange={edit} facets={facets} open={openSections} onOpenChange={setSectionOpen} inSheet />
      </Sheet>
    </div>
  );
}
