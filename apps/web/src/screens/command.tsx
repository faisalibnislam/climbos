"use client";
// Search everything, or jump to a page. Opens with ⌘K. G then a letter goes straight to a page, and ? lists the keys.
import { Dialog } from "@base-ui/react/dialog";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { call, type Answer } from "@/lib/call";
import { Avatar, cx, Icon, Kbd, Sheet, Button, type IconName } from "@/ui/kit";
import { useApp } from "./app";
import { NewRecord } from "./crm/new";

type Row = { id: string; title: string; note?: string; icon: IconName; avatar?: "round" | "square"; keys?: string; words?: string; group: string; run: (page?: boolean) => void };
const PAGES: { title: string; href: string; icon: IconName; key?: string; words?: string }[] = [
  { title: "Home", href: "/app", icon: "house", key: "H" }, { title: "Tasks", href: "/app/tasks", icon: "square-check", key: "T", words: "to do" }, { title: "Growth", href: "/app/growth", icon: "star", words: "ideas plan" }, { title: "Reports", href: "/app/reports", icon: "chart-simple", key: "R", words: "numbers" },
  { title: "People", href: "/app/people", icon: "users", key: "P", words: "contacts" }, { title: "Companies", href: "/app/companies", icon: "building", key: "C", words: "clients accounts" }, { title: "Deals", href: "/app/deals", icon: "handshake", key: "D", words: "pipeline sales" }, { title: "Invoices", href: "/app/invoices", icon: "file-invoice", words: "money bills" },
  { title: "Segments", href: "/app/segments", icon: "filter", key: "S", words: "lists groups" }, { title: "Campaigns", href: "/app/campaigns", icon: "paper-plane", key: "M", words: "email newsletter" }, { title: "Automations", href: "/app/automations", icon: "diagram-project", key: "A", words: "workflows" }, { title: "Forms", href: "/app/forms", icon: "rectangle-list" }, { title: "Meetings", href: "/app/meetings", icon: "calendar", words: "bookings" }, { title: "Social", href: "/app/social", icon: "share-nodes", words: "posts" },
  { title: "Tests", href: "/app/tests", icon: "flask", words: "website visitors" }, { title: "Problems", href: "/app/problems", icon: "circle-exclamation" }, { title: "Visits", href: "/app/visits", icon: "chart-line", words: "traffic analytics" }, { title: "Import", href: "/app/import", icon: "upload", words: "csv excel sheet" }, { title: "Merge duplicates", href: "/app/duplicates", icon: "code-branch" }, { title: "Bin", href: "/app/bin", icon: "trash", words: "deleted restore" }, { title: "Settings", href: "/app/settings/account", icon: "gear" },
];
const PATH = { person: "/app/people", company: "/app/companies", deal: "/app/deals" } as const, GROUP = { person: "People", company: "Companies", deal: "Deals" } as const;
type Seen = { kind: keyof typeof PATH; id: string; title: string; note: string };
const typing = (t: EventTarget | null) => t instanceof HTMLElement && Boolean(t.closest("input,textarea,select,[contenteditable],[role=dialog]"));

export function CommandMenu() {
  const { team } = useApp(), router = useRouter(), [open, setOpen] = useState(false), [text, setText] = useState(""), [found, setFound] = useState<{ text: string; list: Answer<"crm.search"> } | null>(null), [slow, setSlow] = useState(false), [failed, setFailed] = useState(false), [at, setAt] = useState(0), [adds, setAdds] = useState<"person" | "company" | "deal" | null>(null), [keys, setKeys] = useState(false), [recent, setRecent] = useState<Seen[]>([]), list = useRef<HTMLDivElement>(null), store = `climbos.seen.${team}`, words = text.trim();
  useEffect(() => {
    let g = 0;
    const show = () => { setText(""); setAt(0); setFound(null); try { setRecent(JSON.parse(localStorage.getItem(store) ?? "[]") as Seen[]); } catch { setRecent([]); } setOpen(true); };
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) { e.preventDefault(); show(); return; }
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (g && Date.now() - g < 1200) { g = 0; const to = PAGES.find((p) => p.key === e.key.toUpperCase()); if (to) { e.preventDefault(); e.stopImmediatePropagation(); router.push(to.href); } return; }
      if (e.key === "g") g = Date.now(); else if (e.key === "?") { e.preventDefault(); setKeys(true); } else if (e.key === "/") { e.preventDefault(); const find = document.querySelector<HTMLInputElement>("main input[placeholder^='Find ']"); if (find) find.focus(); else show(); }
    };
    // First in line, so "g c" goes to Companies and doesn't also start a new record.
    addEventListener("climbos:search", show); addEventListener("keydown", key, true); return () => { removeEventListener("climbos:search", show); removeEventListener("keydown", key, true); };
  }, [router, store]);
  useEffect(() => {
    setFailed(false); setSlow(false); if (!open || words.length < 2) return; let off = false, wait: ReturnType<typeof setTimeout>;
    const t = setTimeout(() => { wait = setTimeout(() => setSlow(true), 500); call("crm.search", { team, text: words }).then((l) => { if (!off) setFound({ text: words, list: l }); }, () => { if (!off) setFailed(true); }).finally(() => { clearTimeout(wait); if (!off) setSlow(false); }); }, 150);
    return () => { off = true; clearTimeout(t); clearTimeout(wait); };
  }, [words, open, team]);
  const rows = useMemo(() => {
    const close = (then: () => void) => () => { setOpen(false); then(); }, go = (href: string) => close(() => router.push(href));
    const record = (group: string) => (s: Seen): Row => ({ id: `${group} ${s.id}`, title: s.title, note: s.note, icon: s.kind === "deal" ? "handshake" : "users", avatar: s.kind === "deal" ? undefined : s.kind === "company" ? "square" : "round", group, run: (page) => { setOpen(false); try { localStorage.setItem(store, JSON.stringify([s, ...recent.filter((r) => r.id !== s.id)].slice(0, 5))); } catch { /* storage is off */ } const path = PATH[s.kind]; router.push(!page && location.pathname === path ? `${path}?peek=${s.kind}:${s.id}` : `${path}/${s.id}`); } });
    const all: Row[] = [
      { id: "new person", title: "New person", words: "add contact", icon: "plus", group: "New", run: close(() => setAdds("person")) }, { id: "new company", title: "New company", words: "add client", icon: "plus", group: "New", run: close(() => setAdds("company")) }, { id: "new deal", title: "New deal", words: "add", icon: "plus", group: "New", run: close(() => setAdds("deal")) }, { id: "new test", title: "New website test", words: "add visitors", icon: "plus", group: "New", run: go("/app/tests/new") },
      ...PAGES.map((p): Row => ({ id: p.href, title: p.title, words: p.words, icon: p.icon, keys: p.key && `G ${p.key}`, group: "Go to", run: go(p.href) })),
    ];
    const w = words.toLowerCase().split(/\s+/).filter(Boolean), fits = all.filter((r) => w.every((x) => `${r.title} ${r.words ?? ""}`.toLowerCase().split(" ").some((y) => y.startsWith(x))));
    if (!words) return [...recent.map(record("Recent")), ...all];
    const hits = found && words.length >= 2 ? (["person", "company", "deal"] as const).flatMap((k) => found.list.filter((f) => f.kind === k).map((f) => record(GROUP[k])({ kind: k, id: f.id, title: f.title, note: f.note }))) : [];
    return [...hits, ...fits, { id: "ask", title: `Ask climbOS: “${words}”`, icon: "sparkles" as const, group: "Ask", run: close(() => dispatchEvent(new CustomEvent("climbos:ask", { detail: { text: words } }))) }];
  }, [words, found, recent, router, store]);
  useEffect(() => { setAt(0); }, [words]);
  useEffect(() => { list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" }); }, [at]);
  const here = Math.min(at, rows.length - 1), nothing = words.length >= 2 && found?.text === words && rows.length === 1;
  return (
    <>
      <Dialog.Root open={open} onOpenChange={setOpen}><Dialog.Portal><Dialog.Backdrop className="fixed inset-0 z-50 bg-scrim" />
        <Dialog.Popup aria-label="Search" className="fixed left-1/2 top-[15%] z-50 flex max-h-[60dvh] w-[640px] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-panel bg-surface text-ui shadow-lg outline-none max-sm:inset-0 max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:rounded-none">
          <div className="relative flex h-12 shrink-0 items-center gap-2.5 border-b border-line-2 px-4"><Icon name="magnifying-glass" size={14} className="text-fg-3" />
            <input autoFocus role="combobox" aria-label="Search" aria-expanded aria-controls="command-list" aria-activedescendant={rows[here] && `command-${here}`} value={text} onChange={(e) => setText(e.target.value)} placeholder="Search people, companies, deals, or type a command" className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-fg-3"
              onKeyDown={(e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((here + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length); } else if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); rows[here]?.run(e.metaKey || e.ctrlKey); } }} />
            <button type="button" onClick={() => setOpen(false)} className="text-fg-2 sm:hidden">Close</button>{slow && <span className="absolute inset-x-0 -bottom-px h-0.5 overflow-hidden"><span className="slide block h-full w-[35%] bg-leaf" /></span>}</div>
          <div ref={list} id="command-list" role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto p-2">
            {slow && <p role="status" className="px-2 py-1.5 text-meta text-fg-2">Searching</p>}{failed && <p role="status" className="px-2 py-1.5 text-amber">Search isn’t answering. Commands still work.</p>}{nothing && <p role="status" className="px-2 py-3 text-fg-2">Nothing called “{words}”.</p>}
            {rows.map((r, i) => <div key={r.id}>{rows[i - 1]?.group !== r.group && r.group !== "Ask" && <p className="px-2 pb-1 pt-2 text-caption text-fg-3">{r.group}</p>}
              <div id={`command-${i}`} role="option" aria-selected={i === here} onPointerMove={() => { if (i !== here) setAt(i); }} onClick={(e) => r.run(e.metaKey || e.ctrlKey)} className={cx("flex h-9 cursor-default items-center gap-2.5 rounded-chip px-2", i === here && "bg-hover")}>{r.avatar ? <Avatar name={r.title} size={20} square={r.avatar === "square"} /> : <span className="grid size-5 place-items-center text-fg-2"><Icon name={r.icon} size={13} /></span>}<span className="truncate">{r.title}</span>{r.note && <span className="min-w-0 flex-1 truncate text-fg-2">{r.note}</span>}{r.keys && <span className="ml-auto"><Kbd keys={r.keys} /></span>}</div></div>)}
          </div>
        </Dialog.Popup></Dialog.Portal></Dialog.Root>
      <NewRecord kind={adds} onClose={() => setAdds(null)} />
      <Sheet open={keys} title="Keys" onClose={() => setKeys(false)} footer={<Button kind="primary" onClick={() => setKeys(false)}>Done</Button>}><dl className="grid grid-cols-[1fr_auto] gap-y-2">{([["Search or jump to", "⌘K"], ["Ask climbOS", "⌘J"], ["New record on a list", "C"], ...PAGES.flatMap((p) => p.key ? [[`Go to ${p.title}`, `G ${p.key}`]] : []), ["Undo", "⌘Z"]] as [string, string][]).map(([t, k]) => <div key={t} className="contents"><dt>{t}</dt><dd><Kbd keys={k} /></dd></div>)}</dl></Sheet>
    </>
  );
}
