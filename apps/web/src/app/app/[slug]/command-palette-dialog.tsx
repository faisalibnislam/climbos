"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentType, type SVGProps } from "react";
import { IconBuilding, IconCalendar, IconChat, IconDeal, IconFlask, IconGrid, IconInbox, IconLayout, IconMail, IconMegaphone, IconPlus, IconSearch, IconSettings2, IconShield, IconSpark, IconTarget, IconUser, IconUsers } from "@/components/icons";
import { SETTINGS_GROUPS, settingsHref } from "@/lib/settings-routes";
import { applyToDirectory, chipText, FIELD_LABEL, GROUP_OF, looksLikeLeadSearch, parseCached, rankPalette, type PaletteItem } from "@climbos/leads/search";
import { filtersToQuery, normaliseFilters } from "@/lib/directory-search";
import { createSmartClient, hasEngine } from "@/lib/smart-search";
import { createClient } from "@/lib/supabase/client";
import { NAV_SECTIONS } from "./nav-links";
import { WorkspaceTile } from "@/components/workspace-tile";
import { Spinner } from "@/components/ui/spinner";

type Icon = ComponentType<SVGProps<SVGSVGElement>>;
type Entry = { id: string; group: string; label: string; hint?: string; href: string; icon: Icon; keywords?: string; kind?: string };
type Hit = { kind: string; id: string; title: string; subtitle: string | null; parent_id: string | null };
type W = { name: string; slug: string; logo?: string | null };

const KIND: Record<string, { label: string; icon: Icon; href: (h: Hit) => string }> = {
  company: { label: "Company", icon: IconBuilding, href: (h) => `/leads/companies/${h.id}` },
  // People have no page of their own: open their row on the company page, or in the people list.
  contact: { label: "Person", icon: IconUser, href: (h) => `/leads/contacts/${h.id}` },
  deal: { label: "Deal", icon: IconDeal, href: (h) => `/leads/pipeline/${h.id}` },
  partner: { label: "Partner", icon: IconUsers, href: (h) => `/partners/${h.id}` },
  journey: { label: "Journey", icon: IconMail, href: (h) => `/journeys/${h.id}` },
  content: { label: "Content", icon: IconCalendar, href: (h) => `/calendar/${h.id}` },
  page: { label: "Landing page", icon: IconLayout, href: (h) => `/pages/${h.id}` },
  experiment: { label: "Experiment", icon: IconFlask, href: (h) => `/experiments/${h.id}` },
  plan_item: { label: "Plan item", icon: IconSpark, href: (h) => `/plan/${h.id}` },
  // Smart search (migration 20261217100000 and the Mac's meaning results).
  signal: { label: "Signal", icon: IconSpark, href: (h) => `/leads/signals?q=${encodeURIComponent(h.title.slice(0, 100))}` },
  opportunity: { label: "Opportunity", icon: IconTarget, href: (h) => `/leads/opportunities/${h.id}` },
  tender: { label: "Tender", icon: IconLayout, href: (h) => `/leads/signals?view=tenders&q=${encodeURIComponent(h.title.slice(0, 100))}` },
  list: { label: "List", icon: IconUsers, href: (h) => `/leads/companies?list=${h.id}` },
  topic: { label: "Topic", icon: IconSpark, href: (h) => `/leads/signals?topic=${h.id}` },
  directory: { label: "Directory", icon: IconUser, href: (h) => `/leads/directory?q=${encodeURIComponent(h.title.slice(0, 100))}` },
  campaign: { label: "Campaign", icon: IconMegaphone, href: (h) => `/outreach/campaigns/${h.id}` },
  thread: { label: "Conversation", icon: IconChat, href: (h) => `/outreach/unibox?thread=${h.id}` },
  mailbox: { label: "Mailbox", icon: IconInbox, href: (h) => `/outreach/mailboxes?open=${h.id}` },
};

/** A workspace's logo (or initial) in the 16px icon slot. */
const tileIcons = new Map<string, Icon>();
function tileIcon(w: W): Icon {
  const key = `${w.name}|${w.logo ?? ""}`;
  let icon = tileIcons.get(key);
  if (!icon) {
    const Tile = () => <WorkspaceTile name={w.name} logo={w.logo} size={16} />;
    Tile.displayName = "WorkspaceIcon";
    icon = Tile as unknown as Icon;
    tileIcons.set(key, icon);
  }
  return icon;
}

export type CommandPaletteProps = {
  slug: string;
  workspaceId: string;
  canEdit: boolean;
  showAdmin?: boolean;
  workspaces: W[];
};

/**
 * The palette itself: jump to any page, run a common action, switch
 * workspace, or find a company, person, deal, partner, journey, post, page,
 * experiment or plan item by name. Loaded on first open by
 * command-palette.tsx, which owns the shortcut. It opens with no animation
 * (keyboard, many times a day); only the scrim fades.
 */
export default function CommandPaletteDialog({
  slug,
  workspaceId,
  canEdit,
  showAdmin = false,
  workspaces,
  onClose,
}: CommandPaletteProps & { onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [hits, setHits] = useState<{ q: string; rows: Hit[] }>({ q: "", rows: [] });
  const [loading, setLoading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const cache = useRef(new Map<string, Hit[]>());
  const baseId = useId();
  const base = `/app/${slug}`;

  const hide = useCallback(() => onClose(), [onClose]);

  useEffect(() => {
    input.current?.focus();
  }, []);

  // Records from the database, debounced, newest request wins.
  const term = query.trim();
  useEffect(() => {
    if (term.length < 2) return;
    const cached = cache.current.get(term);
    if (cached) {
      queueMicrotask(() => setHits({ q: term, rows: cached }));
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const rows = await searchHits(workspaceId, term, ctl.signal);
        if (ctl.signal.aborted) return;
        cache.current.set(term, rows);
        setHits({ q: term, rows });
      } catch {
        // Aborted or offline: keep what's shown.
      } finally {
        if (!ctl.signal.aborted) setLoading(false);
      }
    }, 120);
    return () => {
      clearTimeout(t);
      ctl.abort();
      // An aborted search never reaches finally's setLoading: clear it here so the spinner can't stick.
      setLoading(false);
    };
  }, [term, workspaceId]);

  // Meaning results from the Mac (companies by what they do, the Directory's people by name, signals and tenders
  // by meaning, pages and settings by meaning): they join a few hundred milliseconds after the keyword hits.
  const smart = useMemo(() => createSmartClient(createClient()), []);
  const [meaning, setMeaning] = useState<{ q: string; items: PaletteItem[] }>({ q: "", items: [] });
  const pageList = useMemo(
    () => [
      ...NAV_SECTIONS.flatMap((s) => s.items.map((i) => ({ id: `n-${i.href || "home"}`, label: i.label, kind: "nav", hint: `${s.label ?? ""} ${i.keywords ?? ""}`.trim() }))),
      ...SETTINGS_GROUPS.flatMap((g) => g.tabs.map((t) => ({ id: `s-${t.id}`, label: t.label, kind: "setting", hint: `${g.label} ${t.keywords}` }))),
    ],
    [],
  );
  useEffect(() => {
    if (!smart.available || term.length < 3) return;
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      const items = await smart.palette(workspaceId, term, pageList, ctl.signal).catch(() => [] as PaletteItem[]);
      if (!ctl.signal.aborted) setMeaning({ q: term, items });
    }, 200);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [smart, term, workspaceId, pageList]);

  // "Search this in Find": a query that reads like a search for leads opens Find with the filters read from it.
  const findAction = useMemo((): Entry | null => {
    if (!hasEngine() || term.length < 3) return null;
    const r = parseCached(term, { page: "find" });
    if (!looksLikeLeadSearch(term, r.chips.length)) return null;
    const f = normaliseFilters(applyToDirectory({}, { text: term, chips: r.chips, keywords: r.keywords }));
    return {
      id: "a-find-search",
      group: "Actions",
      kind: "action",
      label: `Search “${term}” in Find`,
      hint: r.chips.map((c) => chipText(c, FIELD_LABEL[c.field])).join(" · "),
      href: `${base}/leads/directory?${filtersToQuery(f)}`,
      icon: IconSearch,
      keywords: term,
    };
  }, [term, base]);

  const entries = useMemo(() => {
    const actions: Entry[] = [
      { id: "a-leads", group: "Actions", label: "Find leads", hint: "Search businesses by type and place", href: `${base}/leads`, icon: IconTarget, keywords: "prospects companies" },
      { id: "a-audit", group: "Actions", label: "Run audit", hint: "Check your site and refresh the plan", href: `${base}/plan`, icon: IconSpark, keywords: "seo site crawl" },
      ...(canEdit
        ? [
            { id: "a-task", group: "Actions", label: "New task", hint: "A to-do with a reminder when it's due", href: `${base}/tasks?new=1`, icon: IconPlus, keywords: "todo to-do reminder follow-up call back" },
            { id: "a-journey", group: "Actions", label: "New journey", hint: "Welcome, win-back or review request", href: `${base}/journeys#new-journey`, icon: IconPlus, keywords: "email" },
            { id: "a-page", group: "Actions", label: "New landing page", href: `${base}/pages`, icon: IconPlus, keywords: "form" },
            { id: "a-post", group: "Actions", label: "Plan a post", href: `${base}/calendar`, icon: IconPlus, keywords: "content social" },
            { id: "a-feedback", group: "Actions", label: "Add feedback", href: `${base}/insights`, icon: IconChat, keywords: "review survey" },
          ]
        : []),
    ];
    const nav: Entry[] = NAV_SECTIONS.flatMap((s) =>
      s.items.map((i) => ({ id: `n-${i.href || "home"}`, group: "Go to", label: i.label, hint: s.label ?? undefined, href: base + i.href, icon: i.icon, keywords: i.keywords })),
    );
    const settings: Entry[] = [
      ...SETTINGS_GROUPS.flatMap((g) =>
        g.tabs.map((t) => ({ id: `s-${t.id}`, group: "Settings", label: t.label, hint: g.label, href: settingsHref(slug, t.id), icon: IconSettings2, keywords: `settings ${t.keywords}` })),
      ),
      ...(showAdmin ? [{ id: "s-admin", group: "Settings", label: "Admin console", hint: "Owner and Admin", href: "/admin", icon: IconShield, keywords: "staff admin" }] : []),
    ];
    const spaces: Entry[] = [
      { id: "w-all", group: "Workspaces", label: "All workspaces", hint: "Numbers for every workspace", href: "/workspaces", icon: IconGrid, keywords: "agency clients switch" },
      ...workspaces
        .filter((w) => w.slug !== slug)
        .map((w) => ({
          id: `w-${w.slug}`,
          group: "Workspaces",
          label: `Switch to ${w.name}`,
          href: `/app/${w.slug}`,
          icon: tileIcon(w),
          keywords: "workspace client",
        })),
    ];
    const all = [...actions, ...nav, ...settings, ...spaces];
    if (!term) return all;
    // With a query: keyword hits, meaning hits and the static entries ranked together (rankPalette), in groups
    // (Companies, People, Directory, Signals, Opportunities, Tenders, Lists, …, Go to, Settings), best group first.
    const byId = new Map<string, Entry>();
    const kindOf = (e: Entry) => (e.id.startsWith("a-") ? "action" : e.id.startsWith("n-") ? "nav" : e.id.startsWith("s-") ? "setting" : "workspace");
    const local: PaletteItem[] = [...(findAction ? [findAction] : []), ...all].map((e) => {
      byId.set(`${kindOf(e)}:${e.id}`, e);
      return { kind: kindOf(e), id: e.id, title: e.label, subtitle: e.hint ?? null, keywords: `${e.keywords ?? ""} ${e.group}`, source: "static" };
    });
    const record = (h: Hit, source: "keyword" | "meaning", rank: number, score?: number): PaletteItem => {
      const k = KIND[h.kind] ?? KIND.company!;
      byId.set(`${h.kind}:${h.id}`, { id: `r-${h.kind}-${h.id}`, group: GROUP_OF[h.kind] ?? "Records", label: h.title, hint: [k.label, h.subtitle].filter(Boolean).join(" · "), href: base + k.href(h), icon: k.icon });
      return { kind: h.kind, id: h.id, title: h.title, subtitle: h.subtitle, rank, score, source };
    };
    const keyword = term.length >= 2 && hits.q === term ? hits.rows.map((h, i) => record(h, "keyword", i)) : [];
    const fromMac = meaning.q === term ? meaning.items : [];
    const meaningItems = fromMac
      .filter((m) => m.kind !== "nav" && m.kind !== "setting")
      .map((m, i) => (m.source === "keyword" ? { ...record({ kind: m.kind, id: m.id, title: m.title, subtitle: m.subtitle ?? null, parent_id: null }, "keyword", m.rank ?? i) } : record({ kind: m.kind, id: m.id, title: m.title, subtitle: m.subtitle ?? null, parent_id: null }, "meaning", i, m.score)));
    // Pages and settings the Mac matched by meaning: the same static entries, scored.
    const staticMeaning = fromMac.filter((m) => (m.kind === "nav" || m.kind === "setting") && byId.has(`${m.kind}:${m.id}`)).map((m) => ({ ...m, source: "meaning" as const }));
    const keywordOnly = meaningItems.filter((m) => m.source === "keyword");
    const groups = rankPalette(term, { keyword: [...keyword, ...keywordOnly], meaning: [...meaningItems.filter((m) => m.source === "meaning"), ...staticMeaning], local });
    return groups.flatMap((g) => g.items.flatMap((it) => {
      const e = byId.get(`${it.kind}:${it.id}`);
      return e ? [{ ...e, group: g.label }] : [];
    }));
  }, [base, canEdit, showAdmin, workspaces, slug, term, hits, meaning, findAction]);

  const current = Math.min(active, Math.max(entries.length - 1, 0));

  const go = (e: Entry | undefined) => {
    if (!e) return;
    onClose();
    router.push(e.href);
  };

  const move = (to: number) => {
    const n = entries.length;
    if (!n) return;
    const next = (to + n) % n;
    setActive(next);
    list.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const keys: Record<string, (() => void) | undefined> = {
      ArrowDown: () => move(current + 1),
      ArrowUp: () => move(current - 1),
      Home: e.ctrlKey ? () => move(0) : undefined,
      End: e.ctrlKey ? () => move(entries.length - 1) : undefined,
      Enter: () => go(entries[current]),
      Escape: hide,
      // Focus stays in the search field while the palette is open.
      Tab: () => {},
    };
    const run = keys[e.key];
    if (!run) return;
    e.preventDefault();
    run();
  };

  let lastGroup = "";
  const listId = `${baseId}-list`;
  const optionId = (i: number) => `${baseId}-opt-${i}`;

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center px-4 pt-[12vh]" onKeyDown={onKeyDown}>
      <div aria-hidden="true" onClick={hide} className="absolute inset-0 bg-scrim animate-[fade_100ms_ease-out]" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search and commands"
        className="relative flex max-h-[min(560px,76vh)] w-full max-w-[560px] flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-lg"
      >
        <div className="flex items-center gap-2 border-b border-line px-3.5">
          <IconSearch className="shrink-0 text-fg-3" />
          <input
            ref={input}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={entries.length ? optionId(current) : undefined}
            aria-autocomplete="list"
            placeholder="Search or jump to…"
            // The dialog itself is the focus cue.
            className="h-12 min-w-0 flex-1 bg-transparent text-body text-fg outline-none placeholder:text-fg-3"
            autoComplete="off"
            spellCheck={false}
          />
          {loading ? <Spinner className="text-fg-3" /> : null}
          {loading ? <span className="sr-only">Searching</span> : null}
          <kbd className="hidden rounded-tiny border border-line-2 px-1 text-caption text-fg-2 sm:inline">Esc</kbd>
        </div>
        <div ref={list} id={listId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {entries.length === 0 ? (
            <p className="px-3 py-8 text-center text-ui text-fg-2">
              {term.length >= 2 && (loading || hits.q !== term) ? "Searching…" : `Nothing matches “${term}”.`}
            </p>
          ) : (
            entries.map((e, i) => {
              const heading = e.group !== lastGroup ? e.group : null;
              lastGroup = e.group;
              const Icon = e.icon;
              const selected = i === current;
              return (
                <div key={e.id}>
                  {heading ? <p className="px-2.5 pb-1 pt-2 text-caption text-fg-2 first:pt-1">{heading}</p> : null}
                  <div
                    id={optionId(i)}
                    role="option"
                    aria-selected={selected}
                    data-index={i}
                    onMouseMove={() => i !== current && setActive(i)}
                    onClick={() => go(e)}
                    className={`flex h-9 cursor-pointer items-center gap-2.5 rounded-chip px-2.5 text-ui ${selected ? "bg-hover text-fg" : "text-fg"}`}
                  >
                    <Icon className={`shrink-0 ${selected ? "text-sage" : "text-fg-3"}`} />
                    <span className="truncate">{e.label}</span>
                    {e.hint ? <span className="ml-auto hidden min-w-0 truncate pl-3 text-meta text-fg-2 sm:block">{e.hint}</span> : null}
                  </div>
                </div>
              );
            })
          )}
        </div>
        <div className="hidden items-center gap-3 border-t border-line px-3.5 py-2 text-caption text-fg-2 sm:flex">
          <span>↑↓ to move</span>
          <span>↵ to open</span>
          <span className="ml-auto">Type 2+ letters to search records</span>
        </div>
      </div>
    </div>
  );
}

/** The workspace search: /api/search on the web; in the desktop bundle (no Next.js server) the same search through the signed-in person's client. */
async function searchHits(workspaceId: string, term: string, signal: AbortSignal): Promise<Hit[]> {
  if (process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1") {
    const { searchWorkspace } = await import("@/app/api/search/route.desktop");
    return (await searchWorkspace(workspaceId, term)).results as Hit[];
  }
  const res = await fetch(`/api/search?ws=${encodeURIComponent(workspaceId)}&q=${encodeURIComponent(term)}`, { signal });
  return res.ok ? ((await res.json()) as { results: Hit[] }).results : [];
}
