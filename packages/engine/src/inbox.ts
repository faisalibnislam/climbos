// What readers did in an inbox scene, read from the pages they stood on. No extra question is asked of them.
import { block, escapeHtml as e, mark, plural, portrait, type FaceSource } from "./figures.ts";
import { kindOf } from "./kinds/index.ts";
import { completed, type Persona, type Run, type Visit } from "./types.ts";

/** The scene's paths. The scene draws them and the engine counts them. */
export const INBOX = { list: "/", email: "/email", reply: "/email/reply", sent: "/email/sent", spam: "/email/spam", deleted: "/email/deleted", link: "/email/link/", unsubscribe: "/email/unsubscribe/", other: "/other/" } as const;
/** How many other emails the inbox shows beside the one under test. The scene draws this many and the report says it. */
export const INBOX_OTHERS = 8;

/** `unsubscribed` is an unsubscribe link followed; it never counts as a clicked link. */
export type InboxActs = { opened: boolean; openedAt: number | null; drafted: boolean; replied: boolean; spam: boolean; deleted: boolean; unsubscribed: boolean; clicks: number; others: number };

/** The path of an address, lower case, without query, hash or a closing slash. */
export const scenePath = (url: string) => (/^[a-z]+:\/\/[^/?#]*([^?#]*)/i.exec(url)?.[1] ?? url.replace(/[?#].*$/, "")).replace(/\/+$/, "").toLowerCase() || "/";
/** Whether a path is this page or one below it. */
export const underPath = (path: string, page: string) => path === page || path.startsWith(`${page}/`);

/** What the page at an inbox path was, in the words a report uses. Null for a path an inbox doesn't have. */
export function inboxPage(path: string): string | null {
  if (path.startsWith(INBOX.link)) return "Opened a link in it";
  if (path.startsWith(INBOX.unsubscribe)) return "Unsubscribed";
  if (path.startsWith(INBOX.other)) return "Another email";
  return { [INBOX.list]: "The inbox", [INBOX.email]: "The email", [INBOX.reply]: "Started a reply", [INBOX.sent]: "Sent a reply", [INBOX.spam]: "Reported it as spam", [INBOX.deleted]: "Deleted it" }[path] ?? null;
}

/** The step whose action led to the page at `at`: the one before it, where the person was when they clicked. */
export const stepBefore = (v: Visit, at: number) => v.steps[Math.max(0, at - 1)]?.index ?? Math.max(0, at - 1);

export function inboxActs(v: Visit): InboxActs {
  const acts: InboxActs = { opened: false, openedAt: null, drafted: false, replied: false, spam: false, deleted: false, unsubscribed: false, clicks: 0, others: 0 };
  const links = new Set<string>(), others = new Set<string>();
  v.steps.forEach((s, i) => {
    const path = scenePath(s.url);
    if (underPath(path, INBOX.email)) {
      acts.opened = true;
      acts.openedAt ??= i;
    }
    if (path === INBOX.reply) {
      acts.drafted = true;
      if (s.stoppedAt != null) acts.replied = true;
    }
    if (underPath(path, INBOX.sent)) acts.replied = true;
    if (underPath(path, INBOX.spam)) acts.spam = true;
    if (underPath(path, INBOX.deleted)) acts.deleted = true;
    if (path.startsWith(INBOX.unsubscribe)) acts.unsubscribed = true;
    if (path.startsWith(INBOX.link)) links.add(path);
    if (path.startsWith(INBOX.other)) others.add(path);
  });
  acts.clicks = links.size;
  acts.others = others.size;
  return acts;
}

export type InboxSummary = { readers: number; opened: number; drafted: number; replied: number; spam: number; deleted: number; clicked: number; unsubscribed: number };

/** How many of the finished readers did each thing. Null when this kind of test has no inbox. */
export function inboxSummary(run: Run): InboxSummary | null {
  if (!kindOf(run.setup).inbox) return null;
  const done = completed(run).map(inboxActs), n = (f: (a: InboxActs) => boolean) => done.filter(f).length;
  return { readers: done.length, opened: n((a) => a.opened), drafted: n((a) => a.drafted), replied: n((a) => a.replied), spam: n((a) => a.spam), deleted: n((a) => a.deleted), clicked: n((a) => a.clicks > 0), unsubscribed: n((a) => a.unsubscribed) };
}

/** A steady number for a text (FNV-1a), so the same person or test always gets the same choice. */
export function fnv1a(text: string): number {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

/** Whether this person reads in dark mode: a steady third, whatever their other traits. */
export function prefersDark(p: Persona): boolean {
  return fnv1a(`dark:${p.id}`) % 3 === 0;
}

export type InboxVersus = { sides: { opened: number; replied: number; spam: number }[]; people: { persona: Persona; opened: boolean[] }[]; dropped: number };

/** Sides compared on the same people. Anyone who didn't finish every side is left out, and counted. */
export function inboxVersus(runs: Run[]): InboxVersus | null {
  if (runs.length < 2 || runs.some((r) => !kindOf(r.setup).inbox)) return null;
  const finished = runs.map((r) => new Map(completed(r).map((v) => [v.persona.id, v]))), everyone = new Map<string, Persona>();
  for (const r of runs) for (const v of r.visits) everyone.set(v.persona.id, v.persona);
  const keep = [...everyone.keys()].filter((id) => finished.every((m) => m.has(id)));
  const acts = (side: number, id: string) => inboxActs(finished[side]!.get(id)!);
  return {
    sides: runs.map((_, i) => ({ opened: keep.filter((id) => acts(i, id).opened).length, replied: keep.filter((id) => acts(i, id).replied).length, spam: keep.filter((id) => acts(i, id).spam).length })),
    people: keep.map((id) => ({ persona: everyone.get(id)!, opened: runs.map((_, i) => acts(i, id).opened) })),
    dropped: everyone.size - keep.length,
  };
}

/** One action of a figure: its name, a mark per person and the count. */
export const actionRow = (name: string, n: number, of: number) => `<div><span>${e(name)}</span><span class=rf-marks aria-hidden=true>${of <= 25 ? mark("good").repeat(n) + mark("mid").repeat(of - n) : `<i class="rf-bar rf-good" style="width:${of ? Math.round((n / of) * 100) : 0}%"></i>`}</span><b>${n}</b></div>`;

/** What the readers did, one row per action, ending with what it can't tell. Null without an inbox or anyone who finished. */
export function inboxPart(run: Run): { note: string; body: string } | null {
  const s = inboxSummary(run), kind = kindOf(run.setup);
  if (!s || !s.readers) return null;
  // Unsubscribing has its own row: it never counts as a clicked link.
  const rows = [["Opened it", s.opened], ["Left it unopened", s.readers - s.opened], ["Started a reply", s.drafted], ["Replied", s.replied], ["Clicked a link", s.clicked], ["Unsubscribed", s.unsubscribed], ["Reported spam", s.spam], ["Deleted it", s.deleted]] as const;
  return { note: `${plural(s.readers, kind.reader)} saw it among ${INBOX_OTHERS} other emails.`, body: `<div class=rf-units>${rows.map(([name, n]) => actionRow(name, n, s.readers)).join("")}</div><p class=rf-note>${e(kind.caveat ?? "")}</p>` };
}
/** The same rows as a figure of their own. */
export function inboxFigures(run: Run, _from?: FaceSource): string {
  const part = inboxPart(run);
  return part ? block("What readers did in the inbox", part.note, part.body) : "";
}

/** The sides side by side, on the people who finished every one. */
export function inboxVersusFigures(runs: Run[], names: string[], from?: FaceSource): string {
  const v = inboxVersus(runs);
  if (!v) return "";
  const n = v.people.length, caveat = kindOf(runs[0]!.setup).caveat ?? "";
  const heads = `<tr><th></th>${names.map((x) => `<th>${e(x)}</th>`).join("")}</tr>`;
  const sums = (title: string, key: "opened" | "replied" | "spam") => `<tr><th>${title}</th>${v.sides.map((s) => `<td><b>${s[key]}</b> of ${n}</td>`).join("")}</tr>`;
  // A mark under each side the person opened.
  const people = v.people.map((p) => `<tr><th><span class=rf-who>${portrait(p.persona, from, "rf-small-face")}<span>${e(p.persona.name)}</span></span></th>${p.opened.map((o) => `<td>${o ? `${mark("good")}<span class=rf-sr>Opened</span>` : "<span class=rf-sr>Not opened</span>"}</td>`).join("")}</tr>`).join("");
  const note = v.dropped ? `${plural(v.dropped, "reader")} left out, because they didn’t finish every side.` : "The same readers saw every side.";
  return block("What readers did in the inbox", note, `<div class=rf-wide><table class="rf-table rf-many">${heads}${sums("Opened", "opened")}${sums("Replied", "replied")}${sums("Reported spam", "spam")}${people}</table></div>${v.dropped ? "<p class=rf-note>Only people who finished every side are compared.</p>" : ""}<p class=rf-note>${e(caveat)}</p>`);
}
