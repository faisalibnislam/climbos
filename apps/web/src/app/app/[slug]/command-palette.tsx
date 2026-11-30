"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentType, type SVGProps } from "react";
import { IconCalendar, IconChat, IconFlask, IconLayout, IconMail, IconPlus, IconSearch, IconSpark, IconTarget, IconUsers } from "@/components/icons";
import { SETTINGS_GROUPS, settingsHref } from "@/lib/settings-routes";
import { NAV_SECTIONS } from "./nav-links";
import { IconBuilding, IconDeal, IconGrid, IconSettings2, IconShield, IconUser } from "./nav-icons";
import { WorkspaceTile } from "@/components/workspace-tile";
import { PALETTE_EVENT } from "./sidebar-frame";

type Icon = ComponentType<SVGProps<SVGSVGElement>>;
type Entry = { id: string; group: string; label: string; hint?: string; href: string; icon: Icon; keywords?: string };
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

/** Matches when every word typed appears in the label or keywords. */
function matches(e: Entry, q: string) {
  if (!q) return true;
  const hay = `${e.label} ${e.keywords ?? ""} ${e.group}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((w) => hay.includes(w));
}

/**
 * ⌘K / Ctrl+K: jump to any page, run a common action, switch workspace, or
 * find a company, person, deal, partner, journey, post, page, experiment or
 * plan item by name.
 */
export function CommandPalette({
  slug,
  workspaceId,
  canEdit,
  showAdmin = false,
  workspaces,
}: {
  slug: string;
  workspaceId: string;
  canEdit: boolean;
  showAdmin?: boolean;
  workspaces: W[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [hits, setHits] = useState<{ q: string; rows: Hit[] }>({ q: "", rows: [] });
  const [loading, setLoading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const cache = useRef(new Map<string, Hit[]>());
  const baseId = useId();
  const base = `/app/${slug}`;

  const show = useCallback(() => {
    returnFocus.current = document.activeElement as HTMLElement | null;
    setQuery("");
    setActive(0);
    setOpen(true);
  }, []);
  const hide = useCallback(() => {
    setOpen(false);
    returnFocus.current?.focus?.();
  }, []);

  // Global shortcut and the search buttons.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (open) hide();
        else show();
      }
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener(PALETTE_EVENT, show);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener(PALETTE_EVENT, show);
    };
  }, [open, show, hide]);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  // Records from the database, debounced, newest request wins.
  const term = query.trim();
  useEffect(() => {
    if (!open || term.length < 2) return;
    const cached = cache.current.get(term);
    if (cached) {
      queueMicrotask(() => setHits({ q: term, rows: cached }));
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/search?ws=${encodeURIComponent(workspaceId)}&q=${encodeURIComponent(term)}`, { signal: ctl.signal });
        const rows = res.ok ? ((await res.json()) as { results: Hit[] }).results : [];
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
    };
  }, [term, open, workspaceId]);

  const entries = useMemo(() => {
    const actions: Entry[] = [
      { id: "a-leads", group: "Actions", label: "Find leads", hint: "Search businesses by type and place", href: `${base}/leads`, icon: IconTarget, keywords: "prospects companies" },
      { id: "a-audit", group: "Actions", label: "Run audit", hint: "Check your site and refresh the plan", href: `${base}/plan`, icon: IconSpark, keywords: "seo site crawl" },
      ...(canEdit
        ? [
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
      ...(showAdmin ? [{ id: "s-admin", group: "Settings", label: "Admin console", hint: "Staff", href: "/admin", icon: IconShield, keywords: "staff admin" }] : []),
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
    const local = [...actions, ...nav, ...settings, ...spaces].filter((e) => matches(e, term));
    const records: Entry[] =
      term.length >= 2 && hits.q === term
        ? hits.rows.map((h) => {
            const k = KIND[h.kind] ?? KIND.company!;
            return { id: `r-${h.kind}-${h.id}`, group: "Records", label: h.title, hint: [k.label, h.subtitle].filter(Boolean).join(" · "), href: base + k.href(h), icon: k.icon };
          })
        : [];
    // With a query, matching records come first; otherwise actions lead.
    return term ? [...records, ...local] : local;
  }, [base, canEdit, showAdmin, workspaces, slug, term, hits]);

  const current = Math.min(active, Math.max(entries.length - 1, 0));

  const go = (e: Entry | undefined) => {
    if (!e) return;
    setOpen(false);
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

  if (!open) return null;

  let lastGroup = "";
  const listId = `${baseId}-list`;
  const optionId = (i: number) => `${baseId}-opt-${i}`;

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center px-4 pt-[12vh]" onKeyDown={onKeyDown}>
      <div aria-hidden="true" onClick={hide} className="absolute inset-0 bg-black/25 animate-[fade_120ms_ease-out]" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search and commands"
        className="relative flex max-h-[min(560px,76vh)] w-full max-w-xl flex-col overflow-hidden rounded-[12px] border border-line bg-surface shadow-lg animate-[pop_140ms_var(--ease)]"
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
            className="h-12 min-w-0 flex-1 bg-transparent text-[14px] text-fg placeholder:text-fg-3"
            // The global :focus-visible ring is unlayered, so a utility class can't turn it off; the dialog itself is the focus cue.
            style={{ outline: "none" }}
            autoComplete="off"
            spellCheck={false}
          />
          {loading ? <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-line-3 border-t-sage" aria-label="Searching" /> : null}
          <kbd className="hidden rounded-[5px] border border-line-2 px-1 font-mono text-[10px] text-fg-3 sm:inline">Esc</kbd>
        </div>
        <div ref={list} id={listId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {entries.length === 0 ? (
            <p className="px-3 py-8 text-center text-[13px] text-fg-3">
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
                  {heading ? <p className="px-2.5 pb-1 pt-2 text-[11px] font-medium text-fg-3 first:pt-1">{heading}</p> : null}
                  <div
                    id={optionId(i)}
                    role="option"
                    aria-selected={selected}
                    data-index={i}
                    onMouseMove={() => i !== current && setActive(i)}
                    onClick={() => go(e)}
                    className={`flex h-9 cursor-pointer items-center gap-2.5 rounded-[6px] px-2.5 text-[13px] ${selected ? "bg-hover text-fg" : "text-fg-2"}`}
                  >
                    <Icon className={`shrink-0 ${selected ? "text-sage" : "text-fg-3"}`} />
                    <span className="truncate">{e.label}</span>
                    {e.hint ? <span className="ml-auto hidden min-w-0 truncate pl-3 text-xs text-fg-3 sm:block">{e.hint}</span> : null}
                  </div>
                </div>
              );
            })
          )}
        </div>
        <div className="hidden items-center gap-3 border-t border-line px-3.5 py-2 text-[11px] text-fg-3 sm:flex">
          <span>↑↓ to move</span>
          <span>↵ to open</span>
          <span className="ml-auto">Type 2+ letters to search records</span>
        </div>
      </div>
    </div>
  );
}
