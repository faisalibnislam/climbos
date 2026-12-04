"use client";

// Quick Add (docs/native-rust-plan.md section 5, item 7b): the page in climbOS for Mac's floating panel, opened from
// any app with the global shortcut (⌥⇧Space unless changed in Settings › Your profile), the menu bar icon or File ›
// New Company. Add a company or a person, add a note to a company, or find something and open it in the main window.
// It uses the app's own actions as the person signed in, in the workspace the main window shows.
//
// Keys: Return adds (or opens the first result), Escape closes, ⌘1–⌘4 switch between Company, Person, Note and Search.
// The panel grows with what it shows (QuickAdd.resize); something half typed stays when it closes.

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ProgressBar } from "@/components/progress";
import { Button, Kbd } from "@/components/ui";
import { Segmented } from "@/components/ui/segmented";
import { inputClass, textareaClass } from "@/components/ui/styles";
import { desktopBridge, type DesktopBridge } from "@/lib/desktop/bridge";
import { createClient } from "@/lib/supabase/client";

export type Mode = "company" | "person" | "note" | "search";
const MODES: { value: Mode; label: string }[] = [
  { value: "company", label: "Company" },
  { value: "person", label: "Person" },
  { value: "note", label: "Note" },
  { value: "search", label: "Search" },
];

export type Found = { kind: "company" | "person"; id: string; name: string; detail: string; companyId: string };

type Result = { ok?: string; error?: string; link?: string } | undefined;

/** The actions Quick Add runs (the app's own; tests pass their own). */
export type QuickAddActions = {
  addCompany: (fd: FormData) => Promise<Result>;
  addPerson: (fd: FormData) => Promise<Result>;
  addNote: (fd: FormData) => Promise<Result>;
  search: (slug: string, q: string) => Promise<Found[]>;
};

/** Companies and people whose name (or email or website) contains `q`, at most 8, in the workspace `slug`. */
async function searchLeads(slug: string, q: string): Promise<Found[]> {
  const term = q.trim().replace(/[%_,()]/g, " ").slice(0, 80);
  if (!term) return [];
  const db = createClient();
  const { data: ws } = await db.from("workspaces").select("id").eq("slug", slug).maybeSingle();
  if (!ws) return [];
  const like = `%${term}%`;
  const [companies, people] = await Promise.all([
    db.from("companies").select("id, name, domain").eq("workspace_id", ws.id).is("removed_at", null).or(`name.ilike.${like},domain.ilike.${like}`).order("name").limit(6),
    db.from("contacts").select("id, full_name, email, role, company_id").eq("workspace_id", ws.id).or(`full_name.ilike.${like},email.ilike.${like}`).limit(6),
  ]);
  const out: Found[] = [];
  for (const c of (companies.data ?? []) as { id: string; name: string; domain: string | null }[]) {
    out.push({ kind: "company", id: c.id, name: c.name, detail: c.domain ?? "Company", companyId: c.id });
  }
  for (const p of (people.data ?? []) as { id: string; full_name: string | null; email: string | null; role: string | null; company_id: string }[]) {
    out.push({ kind: "person", id: p.id, name: p.full_name || p.email || "Someone", detail: [p.role, p.email].filter(Boolean).join(" · ") || "Person", companyId: p.company_id });
  }
  return out.slice(0, 8);
}

const appActions: QuickAddActions = {
  addCompany: async (fd) => (await import("@/app/leads-actions")).addCompany(undefined, fd),
  addPerson: async (fd) => (await import("@/app/crm-actions")).addPerson(undefined, fd),
  addNote: async (fd) => (await import("@/app/crm-actions")).addCompanyNote(undefined, fd),
  search: searchLeads,
};

/** Where a result opens in the main window. */
export function linkFor(slug: string, f: Found): string {
  return `/app/${slug}/leads/companies/${f.companyId}${f.kind === "person" ? `?person=${f.id}` : ""}`;
}

/** Shows `pending` work's progress only once it takes over half a second, with what is happening. */
function Waiting({ pending, label }: { pending: boolean; label: string }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!pending) {
      setLate(false);
      return;
    }
    const t = setTimeout(() => setLate(true), 500);
    return () => clearTimeout(t);
  }, [pending]);
  if (!pending || !late) return null;
  return (
    <div className="flex flex-col gap-1">
      <ProgressBar label={label} />
      <p className="text-meta text-fg-2">{label}</p>
    </div>
  );
}

/** Picks a company by typing part of its name (no native browser list). */
function CompanyPicker({ slug, actions, value, onChange }: { slug: string; actions: QuickAddActions; value: Found | null; onChange: (f: Found | null) => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  const id = useId();
  useEffect(() => {
    if (value || q.trim().length < 2) return setFound([]);
    let live = true;
    const t = setTimeout(() => void actions.search(slug, q).then((r) => live && setFound(r.filter((f) => f.kind === "company"))), 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, slug, actions, value]);
  if (value) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-control border border-line-2 bg-surface-2 px-3 py-1.5 text-ui">
        <span className="truncate">{value.name}</span>
        <button type="button" className="text-meta text-sage underline underline-offset-2" onClick={() => onChange(null)}>
          Change
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <input id={id} aria-label="Company" className={inputClass} placeholder="Company: type to find it" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
      {found.length ? (
        <ul role="listbox" aria-label="Companies" className="flex flex-col rounded-control border border-line bg-surface p-1">
          {found.map((f) => (
            <li key={f.id} role="option" aria-selected={false}>
              <button type="button" className="flex w-full justify-between gap-2 rounded-chip px-2 py-1 text-left text-ui hover:bg-hover" onClick={() => onChange(f)}>
                <span className="truncate">{f.name}</span>
                <span className="truncate text-meta text-fg-2">{f.detail}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function QuickAdd({ initialSlug, initialMode = "company", actions = appActions, bridge = desktopBridge() }: { initialSlug: string; initialMode?: Mode; actions?: QuickAddActions; bridge?: DesktopBridge }) {
  const [slug, setSlug] = useState(initialSlug);
  const [mode, setMode] = useState<Mode>(initialMode);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string; link?: string } | null>(null);
  const [company, setCompany] = useState<Found | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Found[]>([]);
  const [dirty, setDirty] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const close = useCallback(() => void bridge.quietly("QuickAdd", "close", { keep: dirty }), [bridge, dirty]);
  // The app keeps the panel's page while something is typed in it.
  useEffect(() => void bridge.quietly("QuickAdd", "dirty", { dirty }), [bridge, dirty]);
  const open = useCallback((path: string) => void bridge.quietly("QuickAdd", "openInMain", { path }), [bridge]);

  // The app shows the panel again (maybe for another workspace, or from File › New Note).
  useEffect(
    () =>
      bridge.on("QuickAdd", "shown", (data) => {
        const d = (data ?? {}) as { workspace?: unknown; mode?: unknown };
        if (typeof d.workspace === "string" && d.workspace) setSlug(d.workspace);
        if (MODES.some((m) => m.value === d.mode)) setMode(d.mode as Mode);
        setMessage(null);
        requestAnimationFrame(() => form.current?.querySelector<HTMLElement>("input, textarea")?.focus());
      }),
    [bridge],
  );

  // The panel's height follows the card.
  useEffect(() => {
    const el = card.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => void bridge.quietly("QuickAdd", "resize", { height: Math.ceil(el.getBoundingClientRect().height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [bridge]);

  // Escape closes; ⌘1–⌘4 switch.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        close();
      } else if (e.metaKey && /^[1-4]$/.test(e.key)) {
        e.preventDefault();
        setMode(MODES[Number(e.key) - 1]!.value);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);

  // Search as you type.
  useEffect(() => {
    if (mode !== "search" || query.trim().length < 2) return setResults([]);
    let live = true;
    const t = setTimeout(() => void actions.search(slug, query).then((r) => live && setResults(r)), 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [mode, query, slug, actions]);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (mode === "search") {
      if (results[0]) open(linkFor(slug, results[0]));
      return;
    }
    const fd = new FormData(e.currentTarget);
    fd.set("slug", slug);
    if (company) fd.set("company_id", company.companyId);
    if ((mode === "person" || mode === "note") && !company) return setMessage({ tone: "error", text: "Choose the company first." });
    setPending(true);
    setMessage(null);
    try {
      const r = await (mode === "company" ? actions.addCompany(fd) : mode === "person" ? actions.addPerson(fd) : actions.addNote(fd));
      if (r?.error) setMessage({ tone: "error", text: r.error });
      else {
        const link = r?.link ?? (company ? `/app/${slug}/leads/companies/${company.companyId}` : undefined);
        setMessage({ tone: "ok", text: r?.ok ?? "Added.", link });
        form.current?.reset();
        setDirty(false);
      }
    } catch {
      setMessage({ tone: "error", text: "That wasn't saved. Try again." });
    } finally {
      setPending(false);
    }
  };

  const busy = mode === "company" ? "Adding the company" : mode === "person" ? "Adding the person" : "Saving the note";
  let fields: ReactNode;
  if (mode === "company") {
    fields = (
      <>
        <input name="name" aria-label="Company name" className={inputClass} placeholder="Company name" autoFocus required maxLength={200} />
        <input name="website" aria-label="Website" className={inputClass} placeholder="Website (optional), like acme.com" maxLength={300} />
      </>
    );
  } else if (mode === "person") {
    fields = (
      <>
        <CompanyPicker slug={slug} actions={actions} value={company} onChange={setCompany} />
        <input name="full_name" aria-label="Name" className={inputClass} placeholder="Name" maxLength={200} />
        <div className="grid grid-cols-2 gap-2">
          <input name="email" aria-label="Email" className={inputClass} placeholder="Email" maxLength={200} />
          <input name="role" aria-label="Role" className={inputClass} placeholder="Role" maxLength={120} />
        </div>
      </>
    );
  } else if (mode === "note") {
    fields = (
      <>
        <CompanyPicker slug={slug} actions={actions} value={company} onChange={setCompany} />
        <textarea name="note" aria-label="Note" className={textareaClass} placeholder="Note" maxLength={2000} required />
      </>
    );
  } else {
    fields = (
      <>
        <input type="search" aria-label="Search" className={inputClass} placeholder="Find a company or person" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
        {results.length ? (
          <ul aria-label="Results" className="flex flex-col">
            {results.map((f) => (
              <li key={`${f.kind}-${f.id}`}>
                <button type="button" className="flex w-full items-center justify-between gap-3 rounded-chip px-2 py-1.5 text-left text-ui hover:bg-hover" onClick={() => open(linkFor(slug, f))}>
                  <span className="truncate">{f.name}</span>
                  <span className="truncate text-meta text-fg-2">{f.detail}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : query.trim().length >= 2 ? (
          <p className="px-1 text-meta text-fg-2">Nothing found in this workspace.</p>
        ) : null}
      </>
    );
  }

  return (
    <div ref={card} className="flex flex-col gap-3 rounded-panel border border-line-2 bg-surface p-3 shadow-lg" data-quick-add>
      <div className="flex items-center justify-between gap-2">
        <Segmented aria-label="What to add" size="sm" value={mode} options={MODES} onValueChange={(v) => setMode(v as Mode)} />
        <span className="truncate text-meta text-fg-2">{slug ? `In ${slug}` : "No workspace"}</span>
      </div>
      <form ref={form} onSubmit={(e) => void submit(e)} onInput={() => setDirty(true)} className="flex flex-col gap-2">
        {fields}
        <Waiting pending={pending} label={busy} />
        {message ? (
          <p role={message.tone === "error" ? "alert" : "status"} className={`flex items-center justify-between gap-2 text-meta ${message.tone === "error" ? "text-red" : "text-fg-2"}`}>
            <span className="truncate">{message.text}</span>
            {message.link ? (
              <button type="button" className="shrink-0 text-sage underline underline-offset-2" onClick={() => open(message.link!)}>
                Open in climbOS
              </button>
            ) : null}
          </p>
        ) : null}
        <div className="flex items-center justify-between gap-2">
          <span className="text-meta text-fg-2">
            <Kbd>esc</Kbd> to close
          </span>
          {mode === "search" ? null : (
            <Button type="submit" size="sm" pending={pending} disabled={!slug}>
              {mode === "note" ? "Add note" : "Add"}
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
