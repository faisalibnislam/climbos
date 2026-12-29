// An email under test, shown in a plain made-up mail app among other emails. The pages' paths say what each reader
// did (INBOX in the engine), so nothing is asked of them. No script, no logo, system fonts, grey and one blue.
import { INBOX, INBOX_OTHERS, type Device, type Subject } from "@climbos/engine";
import { clean, previewOf, type Email } from "@climbos/email";
import { readableHost } from "./host.ts";
import { escape } from "./html.ts";
import { clockOf, fillers, hash, mulberry32, type Clock, type Filler, type InboxType } from "./fillers.ts";
import { shown as isPicture, typed } from "./picture.ts";
import type { Scene, SceneFile } from "./index.ts";
import { saysLeave } from "./leaving.ts";

const BLUE = "#1a5fd0";

// Shared by both sizes. The message box (.box) is the scene's own: the email's classes all start with "m-" and its
// rules all sit under .mail, so none of them can reach it. It clips and contains everything inside, so nothing in
// an email can cover the bar or the buttons, whatever its CSS does.
const BASE = `*{box-sizing:border-box}
.mail,.mail *{box-sizing:content-box}
html{color-scheme:light dark}
body{margin:0;background:#fff;color:#1d1f23;font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%}
.side a,.row,.bar a,.btn{text-decoration:none}
.full{height:100vh;display:flex;flex-direction:column;overflow:hidden}
.search{display:flex;margin:0}
.search input{width:100%;height:36px;border:1px solid #d9dce1;border-radius:8px;background:#f3f4f6;padding:0 12px;font:inherit;color:inherit}
.row{display:flex;gap:12px;border-bottom:1px solid #eceef1;color:#3a3d42}
.row:hover{background:#f6f7f9}
.dot{flex:none;width:8px;height:8px;border-radius:50%}
.unread .dot{background:${BLUE}}
.who{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sub{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#1d1f23}
.pre,.when,.addr,.to{color:#6b7078}
.when{flex:none;font-size:13px;white-space:nowrap}
.unread .who,.unread .sub,.unread .when{font-weight:600;color:#1d1f23}
.face{flex:none;width:40px;height:40px;border-radius:50%;background:#e4e7ec;color:#3a3d42;display:flex;align-items:center;justify-content:center;font-weight:600}
.bar{flex:none;display:flex;align-items:center;gap:4px;height:52px;padding:0 12px;border-bottom:1px solid #e4e6ea}
.bar a,.bar button{display:inline-flex;align-items:center;height:34px;padding:0 12px;border:0;border-radius:8px;background:none;color:#1d1f23;font:inherit;white-space:nowrap;cursor:pointer}
.bar a:hover{background:#f0f1f3}
.bar .back{color:${BLUE};font-weight:600}
.bar .send{background:${BLUE};color:#fff;font-weight:600}
.acts{margin-left:auto;display:flex;gap:4px}
.ttl{font-weight:600;padding:0 8px}
.head{flex:none;padding:16px 20px 12px;min-width:0}
.head h1{margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;overflow-wrap:anywhere}
.from{display:flex;align-items:center;gap:12px;min-width:0}
.id{flex:1;min-width:0;overflow-wrap:anywhere}
.addr,.to{font-size:13px}
.box{flex:1 1 0;min-height:0;position:relative;overflow:auto;contain:strict;padding:16px 20px;background:#fff;color:#1d1f23;color-scheme:light;border-top:1px solid #e4e6ea}
.mail{display:flow-root;box-sizing:border-box;min-height:100%;overflow-wrap:anywhere}
.mail img{max-width:100%;height:auto}
.mail .blocked{box-sizing:border-box;max-width:100%;padding:8px;background:#f1f2f4;border:1px dashed #cfd3d9;color:#6b7078;font-size:13px;text-align:center;vertical-align:middle}
.empty{margin:0;color:#6b7078}
.letter{flex:1 1 0;min-height:0;overflow:auto;padding:16px 20px;border-top:1px solid #e4e6ea}
.letter p{margin:0 0 14px;overflow-wrap:anywhere}
.done{padding:32px 20px;text-align:center}
.done p{margin:0 0 16px;font-size:17px}
.btn{display:inline-block;padding:8px 16px;border-radius:8px;background:${BLUE};color:#fff;font-weight:600}
.compose{flex:1 1 0;min-height:0;display:flex;flex-direction:column;margin:0}
.fld{flex:none;display:flex;gap:12px;padding:10px 20px;border-bottom:1px solid #eceef1;min-width:0;overflow-wrap:anywhere}
.lbl{flex:none;width:64px;color:#6b7078}
.compose textarea{flex:1 1 0;min-height:120px;width:100%;border:0;padding:16px 20px;font:inherit;color:inherit;background:none;resize:none;outline:none}
`;

const DESKTOP = `.top{flex:none;height:56px;display:flex;align-items:center;gap:24px;padding:0 20px;border-bottom:1px solid #e4e6ea}
.name{flex:none;width:176px;font-size:18px;font-weight:600}
.top .search{flex:1;max-width:560px}
.app{flex:1;min-height:0;display:flex}
.side{flex:none;width:200px;padding:12px 8px;border-right:1px solid #e4e6ea}
.side a,.side .f{display:flex;align-items:center;justify-content:space-between;height:34px;padding:0 12px;border-radius:8px;color:#3a3d42}
.side .on{background:#e8effc;color:${BLUE};font-weight:600}
.count{font-size:13px}
.main{flex:1;min-width:0;display:flex;flex-direction:column;overflow:auto}
.row{align-items:center;height:44px;padding:0 16px 0 12px}
.row .who{flex:0 0 184px}
.what{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
`;

// A phone: rows of a round initial, sender and time, the subject on one line and the preview on two. Nothing is wider than the screen.
const PHONE = `.ptop{position:sticky;top:0;z-index:1;background:#fff;padding:12px 16px 10px;border-bottom:1px solid #e4e6ea}
.ptop h1{margin:0 0 8px;font-size:28px;line-height:1.2}
.row{align-items:flex-start;padding:12px 16px}
.txt{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.line{display:flex;align-items:center;gap:8px;min-width:0}
.line .who{flex:1}
.pre{font-size:14px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}
.bar{padding:0 6px}
.bar a,.bar button{padding:0 10px}
.acts{gap:0}
.head{padding:14px 16px 10px}
.box,.letter{padding-left:16px;padding-right:16px}
.fld,.compose textarea{padding-left:16px;padding-right:16px}
@media(max-width:320px){.bar{flex-wrap:wrap;height:auto;min-height:52px}}
`;

// Dark mode darkens the mail app's own parts. The message box keeps the email's own colours.
const DARK = `@media (prefers-color-scheme: dark){body{background:#16171a;color:#e6e7ea}.top,.side,.bar,.row,.ptop,.fld{border-color:#2a2c31}.ptop{background:#16171a}.search input{background:#222429;border-color:#34373d}.side a,.row,.bar a,.bar button,.face{color:#d5d7db}.side .on{background:#1c2d4a;color:#8fb4f5}.bar .back{color:#8fb4f5}.bar .send,.btn{color:#fff}.pre,.when,.addr,.to,.lbl,.empty{color:#9a9fa7}.sub,.unread .who,.unread .sub,.unread .when{color:#f1f2f4}.face{background:#2a2d33}.row:hover,.bar a:hover{background:#1f2125}.letter{border-color:#2a2c31}}`;

/** Only on an email that has the button, so every other page reads as it did. */
const UNSUB = `.unsub{font-size:13px;color:${BLUE};white-space:nowrap}@media (prefers-color-scheme: dark){.unsub{color:#8fb4f5}}`;

/** Only on an email that came with files. */
const FILES = `.files{display:flex;flex-wrap:wrap;gap:8px;padding:0 20px 24px}.file{padding:10px 14px;border:1px solid #d9dce1;border-radius:8px;color:inherit;text-decoration:none;overflow-wrap:anywhere}@media (prefers-color-scheme: dark){.file{border-color:#34373d}}`;

type Row = { from: string; address: string; subject: string; preview: string; time: string; unread: boolean; href: string };
type Ctx = { device: Device; css: string; unread: number; /** Where this inbox's list is. */ home: string; /** Where its other folders are, and which one is open. */ folders: string; open?: Folder };
/** The folders beside the inbox. */
const FOLDERS = ["Starred", "Sent", "Drafts", "Spam", "Trash"] as const;
type Folder = (typeof FOLDERS)[number];

const initial = (name: string) => escape(([...name.trim()][0] ?? "?").toUpperCase());

function doc(c: Ctx, title: string, body: string, o: { full?: boolean; css?: string } = {}): string {
  const style = `<style>${c.css}</style>${o.css ? `<style>${o.css}</style>` : ""}`;
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>${escape(title)}</title>${style}</head>`;
  if (c.device === "phone") return `${head}<body${o.full ? ` class="full"` : ""}>${body}</body></html>`;
  const folders = FOLDERS.map((f) => `<a${c.open === f ? ` class="on"` : ""} href="${c.folders}${f.toLowerCase()}">${f}</a>`).join("");
  return `${head}<body class="full"><header class="top"><span class="name">Mail</span>${search(c)}</header><div class="app"><nav class="side"><a${c.open ? "" : ` class="on"`} href="${c.home}">Inbox<span class="count">${c.unread}</span></a>${folders}</nav><main class="main">${body}</main></div></body></html>`;
}
const search = (c: Ctx) => `<form class="search" action="${c.home}" method="get" role="search"><input name="q" type="text" placeholder="Search mail" aria-label="Search mail" autocomplete="off"></form>`;

function list(c: Ctx, rows: Row[]): string {
  const row = (r: Row) => {
    const cls = `row${r.unread ? " unread" : ""}`;
    if (c.device === "desktop") return `<a class="${cls}" href="${r.href}"><span class="dot"></span><span class="who" dir="auto">${escape(r.from)}</span><span class="what"><span class="sub" dir="auto">${escape(r.subject)}</span><span class="pre" dir="auto"> — ${escape(r.preview)}</span></span><span class="when">${r.time}</span></a>`;
    return `<a class="${cls}" href="${r.href}"><span class="face" aria-hidden="true">${initial(r.from)}</span><span class="txt"><span class="line"><span class="who" dir="auto">${escape(r.from)}</span><span class="dot"></span><span class="when">${r.time}</span></span><span class="sub" dir="auto">${escape(r.subject)}</span><span class="pre" dir="auto">${escape(r.preview)}</span></span></a>`;
  };
  const body = `<div class="list">${rows.map(row).join("")}</div>`;
  if (c.open) return doc(c, c.open, rows.length ? body : `<div class="done"><p>Nothing in ${c.open}.</p></div>`);
  return doc(c, "Inbox", c.device === "phone" ? `<header class="ptop"><h1>Inbox</h1>${search(c)}</header>${body}` : body);
}

// The sender line under the subject, as a mail app shows it.
const head = (subject: string, name: string, address: string, time: string, leave = "") =>
  `<div class="head"><h1 dir="auto">${escape(subject)}</h1><div class="from"><span class="face" aria-hidden="true">${initial(name)}</span><div class="id"><b dir="auto">${escape(name)}</b>${address ? ` <span class="addr">&lt;${escape(address)}&gt;</span>` : ""}${leave ? ` <a class="unsub" href="${leave}">Unsubscribe</a>` : ""}<div class="to">to me</div></div><span class="when">${time}</span></div></div>`;
const back = (href: string, label: string) => `<header class="bar"><a class="back" href="${href}">${label}</a></header>`;
const done = (c: Ctx, title: string, words: string) => doc(c, title, `${back(c.home, "‹ Inbox")}<div class="done"><p>${words}</p><a class="btn" href="${c.home}">Back to Inbox</a></div>`, { full: true });

/** Where a link in the email would have gone, said plainly. */
function linkWords(href: string): string {
  try {
    const u = new URL(href);
    if (/^https?:$/.test(u.protocol) && u.hostname) return `This link opens ${escape(readableHost(u.hostname))} in your browser.`;
    if (u.protocol === "mailto:") return `This link writes a new email to ${escape(decodeURIComponent(u.pathname).replace(/@([^@,]+)/g, (_m, host: string) => `@${readableHost(host)}`))}.`;
  } catch { /* not an address */ }
  return "This link doesn't open anything.";
}

/** A whole part of an address that means leaving a list: unsubscribe, unsubscribe.php, opt-out, optout. */
const LEAVE = /^(?:unsubscribe|opt[-_]?out)(?:\.[a-z0-9]+)?$/i;
/** Whether a whole folder of the address, or a whole name or value after ?, says unsubscribe or opt out. "adopt-outdoor" doesn't. */
function leavesByAddress(href: string): boolean {
  let u: URL;
  try { u = new URL(href.trim(), "https://email.invalid/"); } catch { return false; }
  const word = (p: string) => { try { return LEAVE.test(decodeURIComponent(p)); } catch { return LEAVE.test(p); } };
  return u.pathname.split("/").some(word) || [...u.searchParams].some(([k, v]) => LEAVE.test(k) || LEAVE.test(v));
}
/** Whether a link's words are mainly about leaving the emails: "Unsubscribe", "Opt out of these emails", "Abmelden", not "Opt out of cookies". */
function leavesByWords(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length > 80) return false;
  if (/\bunsubscribe\b/i.test(t) || saysLeave(t)) return true;
  return /\bopt[\s-]?out\b/i.test(t) && (/^opt[\s-]?out[.!]?$/i.test(t) || /\b(?:e-?mails?|newsletters?|mailings?|list|messages?|subscriptions?)\b/i.test(t));
}
/** Whether a link is plainly an unsubscribe link: its words or address say so, or the List-Unsubscribe header points at it. */
export function isUnsubscribe(href: string, text: string, header: string | null): boolean {
  if (leavesByWords(text) || leavesByAddress(href)) return true;
  const targets = [...(header ?? "").matchAll(/<([^<>]+)>/g)].map((m) => m[1]!.trim());
  return targets.includes(href.trim());
}

/** Stands in for the address of a link that is taken out of an email. */
const NOWHERE = "/nowhere";
const html = (bytes: string): SceneFile => ({ name: "page.html", mime: "text/html", bytes: new TextEncoder().encode(bytes) });

export const subjectOf = (email: Email, spare = "") => email.subject.trim() || spare.trim() || "(no subject)";
const senderOf = (email: Email) => email.fromName.trim() || email.fromAddress.trim() || "Unknown sender";

/**
 * `day` is the day it is opened on, such as 2027-03-08: that of the test, or in a sequence so many days later. `seen` are the pages this reader has been on: an email that was opened is read, and one that was deleted
 * or reported is gone from the list. The rest is one day of a sequence: `under` is where its pages are, `seed` picks its other emails, `around` are those when they are picked already (othersOf), `read` are the addresses
 * of others opened on any day, `title` is what its email's page is called, and `earlier` are the emails that came before, `days` ago, each a page of its own at `href`.
 */
export type InboxDay = { day?: string; seen?: ReadonlySet<string>; under?: string; seed?: string; title?: string; around?: Around; read?: ReadonlySet<string>; earlier?: { email: Email; days: number; href: string; unread?: boolean }[] };

/** When the row at a place in the list came. */
const rowOf = (clock: Clock) => (n: number) => { const i = Math.min(n, clock.times.length - 1); return { time: clock.times[i]!, age: clock.ages[i]! }; };

/** Another email in the list and how many days ago it came. */
export type Other = Filler & { age: number };
/** The other emails of an inbox, and the row the tested one takes among them, from 0. */
export type Around = { at: number; others: Other[] };
/**
 * The emails around the tested one (`title`). In a sequence, `seen` is what the days before showed, with its age today: others are picked as long as there are any,
 * and after that the latest of those come back under the date they had.
 */
export function othersOf(seed: string, inbox: InboxType, title: string, seen: Other[] = [], day?: string): Around {
  const clock = clockOf(inbox, day), row = rowOf(clock), fresh = fillers(seed, inbox, undefined, title, seen.map((f) => f.address), day), at = Math.min(1 + Math.floor(mulberry32(hash(`row:${seed}`))() * 5), fresh.length);
  const back = seen.filter((f, i) => seen.findIndex((x) => x.address === f.address) === i && f.subject.toLowerCase() !== title.toLowerCase()).sort((a, b) => a.age - b.age).slice(0, INBOX_OTHERS - fresh.length);
  return {
    at, others: [
      ...fresh.map((f, i) => ({ ...f, ...row(i < at ? i : i + 1) })),
      ...back.map((f) => ({ ...f, time: clock.when(f.age, row(at).time) })),
    ],
  };
}

/** The inbox for an email kind: a list of 9, the email itself, reply, spam, delete, each link, and each other email. */
export function inboxScene(subject: Subject, files: SceneFile[], device: Device, email: Email, inbox: InboxType = "personal", o: InboxDay = {}): Scene {
  const under = o.under ?? "", IN = Object.fromEntries(Object.entries(INBOX).map(([k, p]) => [k, under + p])) as Record<keyof typeof INBOX, string>;
  const seed = o.seed ?? subject.fields.seed ?? subject.title;
  const title = subjectOf(email, subject.title), name = senderOf(email);
  const clock = clockOf(inbox, o.day), been = (path: string) => o.seen?.has(path) === true;
  const { at, others } = o.around ?? othersOf(seed, inbox, title, [], o.day), { time: today, age } = rowOf(clock)(at);
  const rows: (Row & { age: number })[] = others.map((f, i) => ({ ...f, unread: f.unread && !been(`${IN.other}${i + 1}`) && !o.read?.has(f.address), href: `${IN.other}${i + 1}` }));
  const own = { from: name, address: email.fromAddress, subject: title, preview: previewOf(email), time: today, unread: !been(IN.email), href: IN.email, age };
  rows.splice(at, 0, own);
  // What came on the days before stands where its age puts it, below the new one. Of two as old, the later email comes first.
  const before = (o.earlier ?? []).map((e): Row & { age: number } => {
    const old = age + e.days;
    return { from: senderOf(e.email), address: e.email.fromAddress, subject: subjectOf(e.email), preview: previewOf(e.email), time: clock.when(old, today), unread: e.unread === true, href: e.href, age: old };
  }).reverse();
  if (before.length) rows.splice(at + 1, Infinity, ...[...rows.slice(at + 1), ...before].sort((a, b) => a.age - b.age));
  const gone = been(IN.spam) ? "Spam" : been(IN.deleted) ? "Trash" : null, listed = gone ? rows.filter((r) => r !== own) : rows;
  const c: Ctx = { device, css: BASE + (device === "phone" ? PHONE : DESKTOP) + DARK, unread: listed.filter((r) => r.unread).length, home: IN.list, folders: IN.folder };
  const out = new Map<string, SceneFile>();

  // Pictures: inline ones from the email itself, remote ones only when the web server fetched them at start.
  // Each is shown only when its bytes are a picture and its own header gives a sane size.
  const shown = new Map<string, string>();
  const picture = (key: string, folder: "cid" | "r", f: { mime: string; bytes: Uint8Array } | undefined) => {
    if (!f || !isPicture(f)) return null;
    let path = shown.get(key);
    if (!path) {
      const n = [...shown.keys()].filter((k) => k.startsWith(`${folder}:`)).length + 1;
      path = `${under}/f/${folder}/${n}`;
      shown.set(key, path);
      out.set(path, { name: `${folder}-${n}`, mime: typed(f).mime, bytes: f.bytes });
    }
    return path;
  };
  // Two emails can both call a picture "logo", so an earlier one's are kept apart by `of`.
  const imageIn = (email: Email, of = "") => (src: string) => {
    if (/^cid:/i.test(src)) {
      let id = src.slice(4).trim().replace(/^<|>$/g, "");
      try { id = decodeURIComponent(id); } catch { /* keep as written */ }
      const part = email.inline.find((p) => p.cid === id) ?? email.inline.find((p) => p.cid.toLowerCase() === id.toLowerCase());
      return picture(`cid:${of}${part?.cid}`, "cid", part);
    }
    // A web version's pictures were fetched by their full address, read against its link.
    let full = src;
    if (subject.link) try { full = new URL(src, subject.link).href; } catch { /* keep as written */ }
    const sf = subject.files.find((f) => f.source !== undefined && (f.source === src || f.source === full));
    const f = sf && files.find((x) => x.name === sf.name && x.from === undefined && !x.late);
    // Keyed by the stored file, so two spellings of one picture share one address.
    return picture(`r:${sf?.asset}`, "r", f);
  };
  // A first reading finds the links, so an unsubscribe link can go to its own page; the second draws the email.
  const found = clean(email, { image: () => null, link: () => IN.list }).links;
  const unsubscribes = new Set(found.flatMap((l, i) => (isUnsubscribe(l.href, l.text, email.listUnsubscribe) ? [i + 1] : [])));
  const linkPath = (n: number) => `${unsubscribes.has(n) ? IN.unsubscribe : IN.link}${n}`;
  const cleaned = clean(email, { image: imageIn(email), link: linkPath });
  // As a mail app does: an email that names a way out only in its header gets "Unsubscribe" beside the sender. The address is never used.
  const leave = !unsubscribes.size && /<\s*(?:https?|mailto):[^<>]+>/i.test(email.listUnsubscribe ?? "") ? `${IN.unsubscribe}0` : "";
  const leaving = html(done(c, "Unsubscribe", `You’ve been unsubscribed from ${escape(name)}.`));
  if (leave) out.set(leave, leaving);

  const bar = `<header class="bar"><a class="back" href="${IN.list}">‹ Inbox</a><span class="acts"><a href="${IN.reply}">Reply</a><a href="${IN.spam}">Report spam</a><a href="${IN.deleted}">Delete</a></span></header>`;
  const letter = (inside: string) => `<div class="box">${inside.trim() ? `<div class="mail">${inside}</div>` : `<p class="empty">This email has no text.</p>`}</div>`;
  // Files are named and can be pressed, as in a mail app. What is in them isn't part of the test.
  const attached = (email.attachments ?? []).map((f, i) => { const path = `${IN.file}${i + 1}`; out.set(path, html(doc(c, f, `${back(IN.email, "Back")}<div class="done"><p>${escape(f)}</p><p>This file opens in another app.</p></div>`, { full: true }))); return `<a class="file" href="${path}" dir="auto">${escape(f)}</a>`; }).join("");
  out.set(IN.email, html(doc(leave || attached ? { ...c, css: c.css + (leave ? UNSUB : "") + (attached ? FILES : "") } : c, o.title ?? title, `${bar}${head(title, name, email.fromAddress, today, leave)}${letter(cleaned.html)}${attached && `<div class="files">${attached}</div>`}`, { full: true, css: cleaned.css })));

  const to = email.replyTo || email.fromAddress || name;
  const re = /^re:/i.test(title) ? title : `Re: ${title}`;
  out.set(IN.reply, html(doc(c, re, `<form class="compose" method="post" action="${IN.sent}"><header class="bar"><a href="${IN.email}">Discard</a><span class="ttl">Reply</span><span class="acts"><button class="send" type="submit">Send</button></span></header><div class="fld"><span class="lbl">To</span><span dir="auto">${escape(to)}</span></div><div class="fld"><span class="lbl">Subject</span><span dir="auto">${escape(re)}</span></div><textarea name="reply" aria-label="Your reply" placeholder="Write your reply"></textarea></form>`, { full: true })));
  // A phone's mail app keeps its folders in a menu, which this one doesn't have.
  if (device === "desktop") for (const f of FOLDERS) out.set(`${IN.folder}${f.toLowerCase()}`, html(list({ ...c, open: f }, f === gone ? [{ ...own, unread: false }] : [])));
  out.set(IN.sent, html(done(c, "Reply", "Your reply is on its way.")));
  out.set(IN.spam, html(done(c, "Spam", "Moved to spam.")));
  out.set(IN.deleted, html(done(c, "Deleted", "Deleted.")));
  cleaned.links.forEach((l, i) => {
    const path = linkPath(i + 1);
    if (path.startsWith(IN.unsubscribe)) out.set(path, leaving);
    else out.set(path, html(doc(c, "Link", `${back(IN.email, "Back")}<div class="done"><p>${linkWords(l.href)}</p></div>`, { full: true })));
  });
  others.forEach((f, i) => {
    const paragraphs = f.body.split(/\n\s*\n/).map((p) => `<p>${escape(p.trim()).replace(/\n/g, "<br>")}</p>`).join("");
    out.set(`${IN.other}${i + 1}`, html(doc(c, f.subject, `${back(IN.list, "Back")}${head(f.subject, f.from, f.address, rows.find((r) => r.href === `${IN.other}${i + 1}`)!.time)}<div class="letter">${paragraphs}</div>`, { full: true })));
  });
  for (const e of o.earlier ?? []) {
    // Read already: its words are there, and its links lead nowhere.
    const old = clean(e.email, { image: imageIn(e.email, `${e.href}|`), link: () => NOWHERE }), row = rows.find((r) => r.href === e.href)!;
    out.set(e.href, html(doc(c, row.subject, `${back(IN.list, "Back to the inbox")}${head(row.subject, row.from, row.address, row.time)}${letter(old.html.replaceAll(` href="${NOWHERE}"`, ""))}`, { full: true, css: old.css })));
  }
  return { html: list(c, listed), files: out, read: IN.email, message: ".head, .box", email, after: (seen) => inboxScene(subject, files, device, email, inbox, { ...o, seen }) };
}
