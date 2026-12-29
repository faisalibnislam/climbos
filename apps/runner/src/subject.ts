// Tests of something other than a website: the subject drawn as a page on a private host, which the visitor engine browses as it would a site.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { mailCraft, wordCraft, blanksIn, fill, filler, htmlWords, missing, readdress, takesBlanks, varies, withoutElements, withoutTags, type Blank, type Persona } from "@climbos/engine";
import { applicationChecks, invitationChecks, messageChecks, adShown, boardPlace, cutText, cutUnits, dayPath, DECK, docChecks, docSays, docScene, everyVisit, exchangeFor, exchangesOf, INBOX, isOffice, isPicture, isVideo, KINDS, kindOf, listingChecks, MOST_SCREENS, PAPER, PDF, piecesOf, PPTX, pressChecks, productChecks, readBanner, readClip, readDoc, readSeries, seriesChecks, supportChecks, USUAL_PAGES, videoChecks, voiceChecks, type Asked, type AuditPage, type Auditor, type Check, type Device, type DocFacts, type Kind, type Setup, type Subject, type SubjectFile } from "@climbos/engine";
import { contentChecks, emailOf, imagesOf, linksOf, textOf, type Email } from "@climbos/email";
import { authChecks, type Dns } from "@climbos/email/node";
import { docFacts, docOf, isPdf as isPdfFile, officeRefusal, pageChecks, scene as draw, SCENE_URL, speechOf, PAGE_PICTURE, PAGE_PIXELS, PAGE_WIDTHS, pictureSize, shelfOf, type Scene, type SceneFile, type SceneOptions } from "@climbos/scenes";
import { webkit, type Browser as Engine, type Route } from "playwright";
import { browserEnv, CloudBrowser } from "./browser.ts";
import { partCraft } from "./craft.ts";
import type { Proxy } from "./net.ts";
import { officeParts, UNREAD_DOC } from "./office.ts";
import { shrunk, whole } from "./shrink.ts";
import "./photos.ts";
import { UNREAD_VIDEO, videoFrames } from "./video.ts";
import { TimeUp, within } from "./within.ts";

/** Where every subject test starts. */
export { SCENE_URL };
/** The most PDF pages a test shows, across all its files. The scene says how many more there were. */
const MOST_PAGES = 30;
/** Getting and drawing the files never takes longer than this in all. */
const FILES_SECONDS = 180;
/** The most characters of the page's text the report's checks keep: the website audit's own limit, said here too since pasted text can be long. */
const AUDIT_TEXT = 6000;
/** The most the writer of a sender's blanks reads of the text (Analyst.lines). */
const MOST_TOLD = 5800;

const isPdf = (f: SubjectFile) => f.mime === "application/pdf" || /\.pdf$/i.test(f.name);

/** A scene asks nothing of the network, so its browser needs no proxy. */
const sealed: Proxy = { url: "", refused: new Set(), check: async () => {}, page: async () => { throw new Error("A scene opens no page."); }, close: async () => {} };

/**
 * Checks a subject without Claude: the scene's text, the kind's free checks, and a picture on desktop and phone.
 * An inbox scene is read on its email's own page, and an email also gets the email checks: its content, and with `dns` how its sender is set up.
 * A document is read from what its file holds (`facts`): its first page alone would say little, and a PDF's words stand behind a picture.
 * A sequence is read on every day's email page, and what a company wrote, or replied, as the text that was pasted.
 */
export const subjectAuditor = (engine: Engine, scene: Scene | (((device: Device) => Scene) & { facts?: DocFacts | null; emails?: Email[]; files?: SceneFile[] }), kind: Kind, subject: Subject, o: { dns?: Dns } = {}): Auditor => async (setup, progress, signal) => {
  if (setup.url !== SCENE_URL) throw new Error(`This ${kind.noun} couldn’t be opened. Start a new test.`);
  const { facts = null, emails = [], files = [] } = typeof scene === "function" ? scene : {}, of = (device: Device) => (typeof scene === "function" ? scene(device) : scene);
  const { read, message, email } = of("desktop"), at = read ? new URL(read, SCENE_URL).href : setup.url;
  // The DNS lookups take their time (15 seconds at most), so they go on while the browsers work.
  const sending = email && o.dns && isMailing(subject.type) ? authChecks(email, { dns: o.dns, type: subject.type }) : Promise.resolve([]);
  sending.catch(() => {});
  const desktop = await CloudBrowser.open(engine, "desktop", "none", sealed, signal, null, "en-US", of("desktop"));
  const phone = await CloudBrowser.open(engine, "phone", "none", sealed, signal, null, "en-US", of("phone"));
  try {
    progress(`Opening the ${kind.noun}`);
    const loadSeconds = await desktop.open(at), homeDesktop = (await desktop.picture()).jpeg, { title } = await desktop.state();
    // In an inbox, only the email itself: its header and the message box, not the mail app around it.
    const words = message ? ((await desktop.run<string>(MESSAGE_TEXT, { parts: message })) ?? "") : await desktop.text();
    const wide = email?.html && message ? await partCraft(desktop, message) : null;
    await phone.open(at);
    const homePhone = (await phone.picture()).jpeg, pages = facts ? docPages(subject, facts, loadSeconds) : saidPages(subject, loadSeconds) ?? [{ url: at, title, text: cutUnits(words, AUDIT_TEXT), loadSeconds }];
    const narrow = wide ? await partCraft(phone, message!) : null;
    for (let n = 2; n <= emails.length; n++) {
      signal.throwIfAborted();
      const day = new URL(`${dayPath(n)}${INBOX.email}`, SCENE_URL).href, took = await desktop.open(day);
      pages.push({ url: day, title: (await desktop.state()).title, text: cutText((await desktop.run<string>(MESSAGE_TEXT, { parts: message ?? "body" })) ?? "", AUDIT_TEXT), loadSeconds: took });
    }
    signal.throwIfAborted();
    const checks = [...kind.checks(subject), ...(facts ? docChecks(subject, facts) : []), ...(email ? await emailChecks(email, subject, sending, emails) : []), ...ownChecks(subject, files), ...heard(subject, files), ...(wide ? mailCraft(wide, narrow, { links: linksOf(email!.html!), pictures: imagesOf(email!.html!).filter((p) => !p.pixel).map((p) => ({ src: p.src, alt: p.bare ? null : p.alt })) }) : []), ...smallWords(kind, subject, pages.map((p) => p.text))];
    signal.throwIfAborted();
    return { audit: { pages, checks }, homeDesktop, homePhone };
  } finally { await Promise.allSettled([desktop.close(), phone.close()]); }
};

/** A document's words for the report's writer, who reads USUAL_PAGES pages at most: its slides or pages in that many parts, each under the address of its first. */
function docPages(subject: Subject, facts: DocFacts, loadSeconds: number): AuditPage[] {
  const deck = KINDS[subject.type]?.scene === "slides", One = deck ? "Slide" : "Page", each = Math.ceil(facts.sheets.length / USUAL_PAGES), out: AuditPage[] = [];
  for (let i = 0; i < facts.sheets.length; i += each) {
    const some = facts.sheets.slice(i, i + each), last = i + some.length, share = Math.floor(AUDIT_TEXT / some.length);
    const path = i === 0 ? "" : `${deck ? DECK.slide : PAPER.page}${i + 1}`.slice(1);
    out.push({ url: SCENE_URL + path, title: some.length > 1 ? `${One}s ${i + 1} to ${last}` : `${One} ${last}`, text: some.map((s, k) => cutText(`${One} ${i + k + 1}: ${s.text.trim() || "a picture with no text behind it"}`, share)).join("\n\n"), loadSeconds });
  }
  return out;
}

/** Pieces of a company's writing, or its replies, for the report's writer: all of them, which no single reader's page shows. In five parts at most. Null for anything else. */
function saidPages(subject: Subject, loadSeconds: number): AuditPage[] | null {
  const voice = subject.type === "brandVoice", all = voice ? piecesOf(subject.text ?? "") : subject.type === "support" ? exchangesOf(subject.text ?? "").map((x, i) => ({ title: `Exchange ${i + 1}`, text: `The customer: ${x.asked}\n\nThe reply: ${x.reply}` })) : null;
  if (!all?.length) return null;
  const each = Math.ceil(all.length / USUAL_PAGES), out: AuditPage[] = [];
  for (let i = 0; i < all.length; i += each) {
    const some = all.slice(i, i + each), share = Math.floor(AUDIT_TEXT / some.length);
    out.push({ url: SCENE_URL + (voice && i ? `${PAPER.page}${i + 1}`.slice(1) : ""), title: some.map((p) => p.title).join(", "), text: some.map((p) => cutText(`${p.title}: ${p.text}`, share)).join("\n\n"), loadSeconds });
  }
  return out;
}

/** The size of one of the subject's own pictures, from the file as it is shown. */
const sizeOf = (files: SceneFile[], name?: string): [number, number] | null => {
  const f = files.find((x) => x.name === name && x.from === undefined && !x.late), s = f && pictureSize(f.bytes, f.mime);
  return s ? [s.width, s.height] : null;
};
/** Said in the Checks tab when a video couldn't be read and its thumbnail and title were tested without it. */
const NO_OPENING = "The video couldn’t be read, so nobody saw its opening.";
/** What climbOS heard in a video whose words nobody typed, so the team can see what viewers with the sound on were told. */
function heard(subject: Subject, files: SceneFile[]): Check[] {
  const video = subject.files.find((f) => isVideo(f.mime));
  if (!video || subject.fields.speech?.trim() || !files.some((f) => f.from === video.name && f.at !== undefined && !f.late)) return [];
  const words = speechOf(files, video.name).map((c) => c.text).join(" "), check = { id: "speech", area: "creative", title: "What is said", weight: 0, examples: [] as string[] } as const;
  return [words ? { ...check, result: "pass", detail: `climbOS wrote out what is said: “${words.length > 200 ? `${cutText(words, 200)}…` : words}”` } : { ...check, result: "notChecked", detail: "What is said wasn’t written out." }];
}
/** The free checks of a listing, a video, a set of pieces and support replies. */
function ownChecks(subject: Subject, files: SceneFile[]): Check[] {
  switch (subject.type) {
    case "appListing": return listingChecks(subject, subject.files.map((f) => sizeOf(files, f.name)));
    case "youtube": {
      const { thumb, video, seconds } = readClip(subject), checks = videoChecks(subject, { thumb: sizeOf(files, thumb?.name), seconds });
      if (!video || files.some((f) => f.from === video.name && !f.late)) return checks;
      return checks.filter((c) => c.id !== "captions").map((c) => (c.id === "opening" ? { ...c, result: "notChecked", detail: NO_OPENING } : c));
    }
    case "brandVoice": return voiceChecks(subject);
    case "support": return supportChecks(subject);
    case "page": case "fundraiser": case "invitation": return isPaged(subject) ? pageChecks(subject, files) : [];
    default: return [];
  }
}

/** Filler text and slips in the words. In a story, a script or an article people may spell as their characters speak, and only the filler counts. */
const smallWords = (kind: Kind, subject: Subject, texts: string[]) => wordCraft(texts, takesBlanks(subject.type) || isEmail(subject.type)).filter((c) => c.id !== "slips" || !kind.reads);
/** The text of the parts of the page a scene names. */
const MESSAGE_TEXT = "return [...document.querySelectorAll(parts)].map((e) => e.innerText.trim()).filter(Boolean).join('\\n\\n');";
type Mailing = "newsletter" | "coldEmail" | "pressRelease" | "sequence" | "productEmail";
/** Sent by a company, so how its domain is set up counts. An email from one person to another comes from any mailbox. */
const isMailing = (type: Subject["type"]): type is Mailing => ["newsletter", "coldEmail", "pressRelease", "sequence", "productEmail"].includes(type);
const isEmail = (type: Subject["type"]): type is Mailing | "application" | "message" | "invitation" => isMailing(type) || ["application", "message", "invitation"].includes(type);
/** Shown as one plain page: a page, a fundraiser, or an invitation that is a card. */
const isPaged = (subject: Subject) => { const { inbox, scene, reads } = kindOf({ subject }); return !inbox && !scene && !reads && subject.type !== "message"; };
const wordsOf = (e: Email) => (e.html ? textOf(e.html) : (e.text ?? ""));
/** An email as the checks of a sequence and of a product email read it. */
const mailOf = (e: Email) => ({ subject: e.subject, text: wordsOf(e), links: e.html ? linksOf(e.html).map((l) => l.href) : (wordsOf(e).match(/https?:\/\/[^\s<>"')\]]+/gi) ?? []) });
/** The email's own checks, for a sequence those of its first email and then of them all, for a product email what its moment asks for, and for a press release what a journalist looks for in it. The brand is the website the test named, kept by the server when it started. */
async function emailChecks(email: Email, subject: Subject, sending: Promise<Check[]>, emails: Email[]): Promise<Check[]> {
  if (!isEmail(subject.type)) return [];
  const press = subject.type === "pressRelease" ? pressChecks(wordsOf(email), email.subject) : [], series = subject.type === "sequence" ? readSeries(subject) : null;
  return [
    ...contentChecks(email, { type: subject.type, brand: subject.fields.brand ?? "", ...(series ? { inbox: series.inbox } : {}) }), ...press, ...(await sending.catch(() => [])),
    ...(series ? seriesChecks(emails.map(mailOf), series.gaps) : []), ...(subject.type === "productEmail" ? productChecks(mailOf(email), subject.fields.moment ?? "") : []),
    ...(subject.type === "application" ? applicationChecks(mailOf(email), subject.fields.role ?? "") : subject.type === "invitation" ? invitationChecks(`${email.subject}\n${wordsOf(email)}`) : subject.type === "message" ? messageChecks(wordsOf(email)) : []),
  ];
}

/**
 * Gets the files the subject's scene shows and turns each PDF into page pictures. A file the cloud can't hand out or a PDF that can't be read
 * is left out: the scene then shows it as missing and the test goes on. A file or page the time ran out for is kept as late, with no bytes,
 * so the scene says it took too long. Stopping the test stops this too.
 * A post's video becomes its still frames. A video app's does too, and one that can't be read is left out when there is a thumbnail to judge. In a feed, an article, a profile or a prototype every file is what is being tested, so one that can't be
 * shown throws, and the test stops before anyone is paid for: people would be judged on something nobody saw. A document throws UNREAD_DOC, or for a PDF one of its own sentences.
 */
export async function subjectFiles(subject: Subject, get: (asset: string, signal: AbortSignal) => Promise<Uint8Array | null>, o: { engine?: Engine; signal?: AbortSignal; until?: number } = {}): Promise<SceneFile[]> {
  let until = o.until ?? Date.now() + FILES_SECONDS * 1000;
  if (isDoc(subject)) return await docFiles(subject, get, { ...o, until });
  const out: SceneFile[] = [], kind = kindOf({ subject }), paged = isPaged(subject), shows = kind?.shows ?? (() => false);
  // A post shows one video, its first.
  const video = subject.files.find((f) => isVideo(f.mime));
  // Large photos are made smaller, which nobody can see. A banner keeps its exact size, an email its own files, and a picture the scene would refuse stays refused.
  const smaller = (bytes: Uint8Array, f: SubjectFile) => isPicture(f.mime) && (paged || (kind?.scene !== undefined && kind.scene !== "article" && pictureSize(bytes, f.mime) !== null));
  let left = MOST_PAGES;
  for (const f of subject.files.filter((f) => shows(f.mime))) {
    o.signal?.throwIfAborted();
    const time = until - Date.now(), late = { name: f.name, mime: f.mime, bytes: new Uint8Array(0), late: true };
    if (isVideo(f.mime)) {
      if (f !== video) continue;
      const bytes = time > 0 ? await get(f.asset, AbortSignal.any([...(o.signal ? [o.signal] : []), AbortSignal.timeout(time)])) : null;
      o.signal?.throwIfAborted();
      const thumb = subject.type === "youtube" && readClip(subject).thumb !== null, read = bytes ? await videoFrames(bytes, { signal: o.signal, until, listen: !subject.fields.speech?.trim() }).catch((e: unknown) => { o.signal?.throwIfAborted(); if (thumb) return null; throw e; }) : null;
      if (!read) { if (thumb) continue; throw new Error(UNREAD_VIDEO); }
      until += read.waited;
      read.frames.forEach(({ at, jpeg }, i) => out.push({ name: `frame-${i + 1}.jpg`, mime: "image/jpeg", bytes: jpeg, from: f.name, at }));
      if (read.speech) out.push({ name: "speech.json", mime: "application/json", bytes: new TextEncoder().encode(JSON.stringify(read.speech)), from: f.name });
      if (read.late) out.push({ name: "frame-late.jpg", mime: "image/jpeg", bytes: new Uint8Array(0), from: f.name, late: true });
      continue;
    }
    if (time <= 0) { out.push(late); continue; }
    const bytes = await get(f.asset, AbortSignal.any([...(o.signal ? [o.signal] : []), AbortSignal.timeout(time)]));
    o.signal?.throwIfAborted();
    if (!bytes) { if (Date.now() >= until) out.push(late); continue; }
    if (!isPdf(f)) {
      const small = smaller(bytes, f) ? await shrunk(bytes, { signal: o.signal }) : bytes;
      // One that was made smaller has been read to its end already. One the scene would refuse has its own words.
      if ((kind?.scene || paged) && small === bytes && isPicture(f.mime) && pictureSize(bytes, "", PAGE_PICTURE) !== null && !(await whole(bytes, o.signal))) throw new Error(unreadPicture(f.name));
      o.signal?.throwIfAborted();
      out.push({ name: f.name, mime: f.mime, bytes: small });
      continue;
    }
    const read = await pdfPages(bytes, left, o.engine, { signal: o.signal, until }).catch((e: unknown) => { if (o.signal?.aborted) throw e; return null; });
    if (!read) { if (Date.now() >= until) out.push(late); continue; }
    out.push(...pagesOf(read, left, f.name));
    left -= read.pages.length;
  }
  if (kind?.scene) allShown(subject, out);
  return paged ? await fitted(subject, out, o.signal) : out;
}

/** Said when an uploaded PDF can't be shown: it needs a password to open, or it is missing, came too late, is damaged or has no pages. */
export const LOCKED_PDF = "This PDF has a password. Save it without one and start a new test.", UNREAD_PDF = "This PDF couldn’t be read. Save it again and start a new test.";
export const UNREAD_DOC_PICTURE = "This picture couldn’t be read. Upload it again and start a new test.";
const unreadDoc = (subject: Subject) => { const mime = readDoc(subject).file?.mime ?? ""; return new Error(mime === PDF ? UNREAD_PDF : isPicture(mime) ? UNREAD_DOC_PICTURE : UNREAD_DOC); };
const isDoc = (subject: Subject) => { const kind = docScene(subject.type); return kind === "slides" || kind === "paper"; };
const json = (name: string, from: string, value: unknown): SceneFile => ({ name, mime: "application/json", bytes: new TextEncoder().encode(JSON.stringify(value)), from });
/** A picture no larger than anyone could see, or null for one that can't be read to its end. */
async function sound(bytes: Uint8Array, signal?: AbortSignal): Promise<Uint8Array | null> {
  const small = await shrunk(bytes, { signal });
  return small !== bytes || (await whole(bytes, signal)) ? small : null;
}
/** A document's file as its scene wants it: a PDF's pages with their words, a PowerPoint or Word file's words with its pictures, or a picture. Its bytes say what it is. */
async function docFiles(subject: Subject, get: (asset: string, signal: AbortSignal) => Promise<Uint8Array | null>, o: { engine?: Engine; signal?: AbortSignal; until: number }): Promise<SceneFile[]> {
  const { file } = readDoc(subject), { signal, until } = o, out: SceneFile[] = [], stop = signal ? [signal] : [];
  signal?.throwIfAborted();
  if (file) {
    const time = until - Date.now(), bytes = time > 0 ? await get(file.asset, AbortSignal.any([...stop, AbortSignal.timeout(time)])) : null, from = file.name;
    signal?.throwIfAborted();
    if (!bytes) throw unreadDoc(subject);
    if (isOffice(file.mime)) {
      // A PowerPoint file under a Word file's name isn't what this test was started with.
      if (officeRefusal(bytes, from, file.mime === PPTX ? "pptx" : "docx") !== null) throw new Error(UNREAD_DOC);
      const { doc, pictures } = await officeParts(bytes, from, o.engine, { signal, until });
      out.push(json("doc.json", from, doc));
      // One that is damaged past its start is left out, and the scene says so in its place.
      for (const p of pictures) { const good = await sound(p.bytes, signal); if (good) out.push({ ...p, bytes: good, from }); }
    } else if (isPicture(file.mime)) {
      const good = pictureSize(bytes, file.mime, PAGE_PICTURE) && (await sound(bytes, signal));
      if (good) out.push({ name: from, mime: file.mime, bytes: good });
    } else {
      const read = isPdfFile(bytes) ? await pdfPages(bytes, MOST_PAGES, o.engine, { signal, until }).catch((e: unknown) => { if (e instanceof Error && e.message === LOCKED_PDF) throw e; return null; }) : null;
      signal?.throwIfAborted();
      if (!read?.pages.length) throw unreadDoc(subject);
      out.push(...pagesOf(read, MOST_PAGES, from), json("text.json", from, read.texts));
    }
  }
  signal?.throwIfAborted();
  if (!docFacts(subject, out)) throw unreadDoc(subject);
  return out;
}

/** A PDF's pages as files. Pages past the most are counted with no picture, so the scene can say they aren't shown. When the time ran out first, the pages it would have drawn are marked late instead. */
function pagesOf(read: { pages: Uint8Array[]; total: number }, room: number, from: string): SceneFile[] {
  const drawn = read.pages.length;
  return Array.from({ length: read.total }, (_, i) => ({ name: `page-${i + 1}.png`, mime: "image/png", bytes: read.pages[i] ?? new Uint8Array(0), from, ...(i >= drawn && i < room ? { late: true } : {}) }));
}

export const TOO_MUCH_PAGE = "The pictures on this page are too large to show together. Start a new test with fewer or shorter pictures.";
/** A page's files with its pictures small enough to all be shown. Throws when they can't be, before anyone is paid for. */
async function fitted(subject: Subject, files: SceneFile[], signal?: AbortSignal): Promise<SceneFile[]> {
  const isOwn = (f: SceneFile) => f.from === undefined && isPicture(f.mime) && !f.late, wanted = new Set(subject.files.map((f) => f.name));
  const pixels = (list: SceneFile[]) => list.reduce((sum, f) => { const s = f.from !== undefined || wanted.has(f.name) ? pictureSize(f.bytes, f.mime, PAGE_PICTURE) : null; return sum + (s ? s.width * s.height : 0); }, 0);
  // Pages of a PDF are always shown, so without a picture there is nothing to leave out.
  if (!files.some(isOwn) || pixels(files) <= PAGE_PIXELS) return files;
  for (const widest of PAGE_WIDTHS) {
    const small: SceneFile[] = [];
    for (const f of files) small.push(isOwn(f) ? { ...f, bytes: await shrunk(f.bytes, { widest, signal }) } : f);
    if (pixels(small) <= PAGE_PIXELS) return small;
  }
  throw new Error(TOO_MUCH_PAGE);
}

/** Said when a picture, a banner or a PDF of screens under test can't be shown: it is missing, came too late, is empty, is damaged or isn't what it claims to be. */
export const unreadPicture = (name: string) => `The picture “${cutText(name, 60)}” couldn’t be shown. Start a new test with it saved as a PNG or JPEG.`;
export const wrongSize = (name: string) => `The banner “${cutText(name, 60)}” isn’t the size this test was started with. Upload it again and start a new test.`;
export const unreadScreens = (name: string) => `Some screens in “${cutText(name, 60)}” couldn’t be shown. Start a new test with the screens saved as pictures.`;
export const TOO_MANY_SCREENS = `A prototype can have ${MOST_SCREENS} screens at most. Start a new test with fewer.`;
/** Throws unless every picture and screen under test can be shown. A video has already become its frames, or thrown. */
function allShown(subject: Subject, files: SceneFile[]): void {
  const banners = subject.type === "banner" ? readBanner(subject).banners : [];
  let screens = 0;
  for (const f of subject.files.filter((f) => !isVideo(f.mime))) {
    if (isPdf(f)) {
      const pages = files.filter((x) => x.from === f.name);
      if (!pages.length || pages.some((p, i) => p.late || (i < MOST_PAGES && !p.bytes.length && screens + i < MOST_SCREENS))) throw new Error(unreadScreens(f.name));
      screens += pages.length;
      continue;
    }
    const sizes = files.flatMap((x) => (x.name === f.name && x.from === undefined && !x.late && pictureSize(x.bytes, x.mime)) || []);
    if (!isPicture(f.mime) || !sizes.length) throw new Error(unreadPicture(f.name));
    screens++;
    const expected = banners.find((b) => b.file === f)?.size;
    if (banners.length && !sizes.some((s) => s.width === expected?.[0] && s.height === expected[1])) throw new Error(wrongSize(f.name));
  }
  if (KINDS[subject.type]?.scene === "screens" && screens > MOST_SCREENS) throw new Error(TOO_MANY_SCREENS);
}

/** Said when an email test's email can't be read: its file is missing, came too late, or isn't an email. */
export const UNREAD_EMAIL = "The email couldn’t be read. Start a new test.";
const EMAIL_FILE = /\.(?:eml|html?|txt)$/i;
/** The email under test, from its file or else its pasted text. A file that didn't arrive never plays as a blank email. */
export async function emailFrom(subject: Subject, files: SceneFile[]): Promise<Email> {
  const arrived = (name: string) => files.some((f) => f.name === name && f.from === undefined && !f.late && f.bytes.length > 0);
  if (subject.files.some((f) => f.source === undefined && EMAIL_FILE.test(f.name) && !arrived(f.name))) throw new Error(UNREAD_EMAIL);
  try { return await emailOf(subject, files.filter((f) => !f.late)); } catch { throw new Error(UNREAD_EMAIL); }
}

/** Said when one email of a sequence can't be read. The others are nothing without it. */
export const unreadEmail = (name: string) => `The email “${cutText(name, 60)}” couldn’t be read. Start a new test.`;
/** The emails of a sequence, in order. Each keeps its own subject line, or the one typed beside a file that has none: what the sequence is called is nobody's. */
export async function emailsFrom(subject: Subject, files: SceneFile[]): Promise<Email[]> {
  const { preview: _, ...fields } = subject.fields;
  const { emails, subjects } = readSeries(subject);
  return await Promise.all(emails.map(async (f, i) => {
    try { return await emailFrom({ ...subject, title: subjects[i] ?? "", text: undefined, files: [f], fields }, files.filter((x) => x.name === f.name)); }
    catch { throw new Error(unreadEmail(f.name)); }
  }));
}

/** Said when an AI answer test has no answer for one of its people. */
export const NO_ANSWER = "The assistant’s answer is missing.";
/** The day a test was started, where its browsers are, such as 2027-03-08. Every reader gets the same, also after a restart. */
export const dayOfTest = (date: string): string => new Date(date).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
/** The visit of one of the test's people, in either group. Answers are kept by visit, and a browser knows only who is reading. */
const visitOf = (setup: Setup, reader: string): string | undefined => {
  const second = setup.confirm?.personas.findIndex((p) => p.id === reader) ?? -1;
  return everyVisit(setup).find((v) => v.persona.id === reader)?.id ?? (second < 0 ? undefined : `C${String(second + 1).padStart(2, "0")}`);
};
/**
 * The scene for each device, drawn once. An email test passes the email read from its file. A kind that shows each reader their own version
 * has one scene per reader too, worked out from the setup as the report does, so a test taken over by another runner shows everyone the same page.
 * `o.emails` are a sequence's. `o.answers` gives what each person was answered, by visit: it is asked for when their page is first drawn, as the answers come after the audit.
 * `o.day` is the day of the test (dayOfTest), which an inbox is dated by.
 * `o.begun` says that people may have read it already.
 * `facts` is what the audit reads of a document, as the first reader gets it once its blanks have words, and `emails` and `files` what its checks read.
 */
export function scenes(setup: Setup, files: SceneFile[], email?: Email, o: { emails?: Email[]; answers?: () => Record<string, Asked> | undefined; day?: string; begun?: boolean } = {}): ((device: Device, reader?: string) => Scene) & { facts: DocFacts | null; emails: Email[]; files: SceneFile[]; /** The blanks its words have, filled in or not. */ blanks: Blank[]; /** Those that still need words only the sender has, as things stand now, and the text they are in. */ open(): Blank[]; words: string } {
  const subject = setup.subject!, { rotates, scene: kind, type } = kindOf(setup), drawn = new Map<string, Scene>();
  /** What this reader's own version depends on, for the kinds that aren't an ad's words. */
  const own = (reader?: string): SceneOptions | null => {
    if (kind === "board") return { place: boardPlace(setup, reader ?? "") };
    if (kind === "shelf") return { place: boardPlace(setup, reader ?? ""), others: shelfOf(subject).others };
    if (type === "support") return { turn: exchangeFor(setup, reader ?? "") };
    if (type === "brandVoice") return { turn: Math.max(0, [...setup.personas, ...(setup.confirm?.personas ?? [])].findIndex((p) => p.id === reader)) };
    if (type === "sequence") return { emails: o.emails, day: o.day };
    if (type !== "aiAnswer") return null;
    if (reader === undefined) return {};
    const asked = o.answers?.()?.[visitOf(setup, reader) ?? ""];
    if (!asked) throw new Error(NO_ANSWER);
    return { asked };
  };
  // One that was sent to somebody names them. Every reader gets their own name there instead.
  const anyone = (m: Email): Email => (takesBlanks(type) && !setup.fills?.off && m.toName ? { ...m, subject: readdress(m.subject, m.toName), preview: readdress(m.preview, m.toName), text: m.text && readdress(m.text, m.toName), html: m.html && readdress(m.html, m.toName, true) } : m);
  email &&= anyone(email);
  if (o.emails) o = { ...o, emails: o.emails.map(anyone) };
  // A PowerPoint or Word file's words, which are filled in like pasted ones. A PDF is pictures of its pages, so its blanks stay.
  const file = isDoc(subject) ? readDoc(subject).file : null, held = file && isOffice(file.mime) && takesBlanks(type) ? docOf(files, file.name) : null, holds = held ? docSays(held) : "";
  // A test that began on a runner that left a file's blanks as they were goes on so. Its readers all see the same words then, and nothing claims otherwise.
  const older = o.begun === true && blanksIn(holds).some((b) => !setup.fills?.found?.some((f) => f.raw === b.raw)), inFile = older ? "" : holds;
  // A mass email is filled in for each reader. Whoever looks at it first, for the checks, sees the first reader's.
  const people = [...setup.personas, ...(setup.confirm?.personas ?? [])], sent = [email, ...(o.emails ?? [])].filter((x): x is Email => !!x);
  const words = [/* What a document is called is said in the report only. */ isDoc(subject) ? "" : subject.title, subject.text, subject.fields.preview, inFile, ...sent.flatMap((m) => [m.subject, m.preview, m.text])], each = takesBlanks(type) && !setup.fills?.off && (words.some((w) => varies(w)) || sent.some((m) => varies(m.html, true)));
  const said = [...words, ...sent.map((m) => m.html && withoutTags(withoutElements(m.html, "style|script|title")))].filter(Boolean).join("\n ");
  // Whose a blank is shows in what stands around it, so each text is read by itself.
  const parts = [...words, ...sent.map((m) => m.html && htmlWords(m.html))], before = setup.fills?.found ?? [];
  // A test that began when every name was taken for the reader's goes on so, or its readers wouldn't all have seen the same.
  const as = o.begun === true && blanksIn(parts, type).some((b) => !before.some((f) => f.raw === b.raw && f.kind === b.kind)) ? undefined : type, blanks = takesBlanks(type) ? blanksIn(parts, as) : [];
  const sender = subject.fields.fromName?.trim() || sent[0]?.fromName.trim() || undefined, by = () => ({ fills: setup.fills, sender, type: as });
  const mailFor = (m: Email, p: Persona): Email => ({ ...m, subject: fill(m.subject, p, by()), preview: fill(m.preview, p, by()), text: m.text && fill(m.text, p, by()), html: m.html && fill(m.html, p, { ...by(), html: true }) });
  const subjectFor = (p: Persona): Subject => ({ ...subject, title: fill(subject.title, p, by()), text: subject.text && fill(subject.text, p, by()), fields: subject.fields.preview ? { ...subject.fields, preview: fill(subject.fields.preview, p, by()) } : subject.fields });
  const sayFor = (p: Persona | undefined): SceneOptions["say"] => (p && inFile ? filler(inFile, p, by) : undefined);
  const of = (device: Device, reader?: string) => {
    const p = each ? (people.find((x) => x.id === reader) ?? people[0]) : undefined, who = rotates ? reader : undefined, key = `${device} ${who ?? ""} ${p?.id ?? ""}`;
    let s = drawn.get(key);
    if (!s) {
      try {
        const mine = own(who), its = p ? subjectFor(p) : subject, mail = p && email ? mailFor(email, p) : email;
        s = mine ? draw(its, files, device, mail, undefined, p && mine.emails ? { ...mine, emails: mine.emails.map((m) => mailFor(m, p)) } : mine) : draw(its, files, device, mail, who === undefined ? undefined : adShown(setup, who, device), { day: o.day, say: sayFor(p) });
      } catch (e) { throw e instanceof Error && e.message === "unread" ? unreadDoc(subject) : e; }
      drawn.set(key, s);
    }
    return s;
  };
  const open = () => missing(blanks, setup.fills, sender), from = isDoc(subject) ? readDoc(subject).sender : "";
  /** What the writer of the sender's blanks reads: of a long document its start, and every line with a blank in it, as only so much is read. */
  const told = () => {
    const lines = said.split("\n"), wanted = open().map((b) => b.raw);
    return `${from ? `Sent by ${from}\n\n` : ""}${isDoc(subject) && said.length > MOST_TOLD ? `${cutUnits(said, MOST_TOLD / 3)}\n…\n${lines.filter((l) => wanted.some((w) => l.includes(w))).map((l) => { const at = Math.max(0, l.indexOf(wanted.find((w) => l.includes(w))!) - 150); return cutUnits(l.slice(at).toWellFormed(), 400); }).join("\n")}` : said}`;
  };
  const more = { emails: o.emails ?? [], files, blanks, open, get words() { return told(); }, get facts() { const p = each ? people[0] : undefined; return isDoc(subject) ? docFacts(p ? subjectFor(p) : subject, files, sayFor(p)) : null; } };
  // Read when they are asked for: the audit comes after the blanks have words.
  return Object.defineProperties(of, Object.getOwnPropertyDescriptors(more)) as typeof of & typeof more;
}

// PDF pages, drawn by pdf.js inside WebKit. That needs nothing native besides the browser the runner already has, on a Mac and on Linux,
// and keeps the reading of an uploaded file out of the runner's own process.

const PDF_HOST = "pdf.climbos.invalid", WIDTH = 1280, TALLEST = 8 * WIDTH;
const PAGE_SECONDS = 30, OPEN_SECONDS = 60, TEXT_SECONDS = 10;
/** Where pdf.js is, found on first use: a helper packed without it can still play every test but one with a PDF. */
let pdfjsFolder: string | undefined;
const pdfjs = () => (pdfjsFolder ??= path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")));
/** The parts of pdf.js the page may load. */
const SHARED = ["build/", "cmaps/", "standard_fonts/", "wasm/", "iccs/"];
const types: Record<string, string> = { ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };

async function servePdf(route: Route, pdf: Uint8Array, folder: string) {
  const url = new URL(route.request().url());
  if (url.hostname !== PDF_HOST) return await route.abort("blockedbyclient");
  if (url.pathname === "/") return await route.fulfill({ contentType: "text/html", body: "<!doctype html><title>PDF</title>" });
  if (url.pathname === "/file.pdf") return await route.fulfill({ contentType: "application/pdf", body: Buffer.from(pdf) });
  let wanted = "";
  try { wanted = path.posix.normalize(decodeURIComponent(url.pathname)).replace(/^\/pdfjs\//, ""); } catch { /* not a file of ours */ }
  if (!url.pathname.startsWith("/pdfjs/") || wanted.includes("..") || !SHARED.some((d) => wanted.startsWith(d))) return await route.fulfill({ status: 404, body: "" });
  const body = await readFile(path.join(folder, wanted)).catch(() => null);
  return body ? await route.fulfill({ contentType: types[path.extname(wanted)] ?? "application/octet-stream", body }) : await route.fulfill({ status: 404, body: "" });
}

// Scripts for the page, kept as text: they run in WebKit, not here.
const OPEN = `(async () => {
  const lib = await import("/pdfjs/build/pdf.mjs");
  lib.GlobalWorkerOptions.workerSrc = "/pdfjs/build/pdf.worker.mjs";
  window.doc = await lib.getDocument({ url: "/file.pdf", cMapUrl: "/pdfjs/cmaps/", standardFontDataUrl: "/pdfjs/standard_fonts/", wasmUrl: "/pdfjs/wasm/", iccUrl: "/pdfjs/iccs/", enableXfa: false, isEvalSupported: false }).promise.catch((e) => { if (e && e.name === "PasswordException") return null; throw e; });
  return window.doc && window.doc.numPages;
})()`;
const DRAW = `async (n, width, tallest) => {
  const page = await window.doc.getPage(n), plain = page.getViewport({ scale: 1 });
  const view = page.getViewport({ scale: Math.min(width / plain.width, tallest / plain.height) });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(view.width); canvas.height = Math.round(view.height);
  const pen = canvas.getContext("2d");
  pen.fillStyle = "#fff"; pen.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: pen, viewport: view }).promise;
  page.cleanup();
  return canvas.toDataURL("image/png");
}`;
/** The most characters of a page's words, and the fewest words of one size that count as text to read: a page number or a footer has fewer. */
const PAGE_TEXT = 4000, LINE_WORDS = 5;
const WORDS = String.raw`async (n, most, least) => {
  const page = await window.doc.getPage(n), [x1, y1, x2, y2] = page.view, high = page.rotate % 180 ? x2 - x1 : y2 - y1, { items } = await page.getTextContent();
  const sizes = new Map(), counts = new Intl.Segmenter("en", { granularity: "word" });
  let text = "", size = null;
  for (const { str, height, hasEOL } of items) {
    if (str === undefined) continue;
    if (text.length < most) text += str + (hasEOL ? "\n" : "");
    // Sizes a hair apart are one. A space has no size of its own.
    if (str.trim() && height > 0) { const now = Math.round(height * 2) / 2; if (now !== size) sizes.set(now, (sizes.get(now) || "") + " "); size = now; }
    if (size !== null) sizes.set(size, ((sizes.get(size) || "") + str + (hasEOL ? " " : "")).slice(0, most));
  }
  page.cleanup();
  const enough = [...sizes].filter(([, said]) => [...counts.segment(said)].filter((s) => s.isWordLike).length >= least).map(([s]) => s);
  return { text: text.slice(0, most).toWellFormed(), smallest: enough.length && high > 0 ? Math.min(...enough) / high : null };
}`;
type PageText = { text: string; smallest: number | null };

/**
 * Draws a PDF's first `most` pages as PNGs 1280 pixels wide (narrower only for a very tall page), and counts all its pages.
 * Pages not drawn by `until` are left undrawn. `texts` holds the words of each drawn page and the height of its smallest text as a share of
 * the page's, or neither when they can't be read. Throws LOCKED_PDF for one that needs a password to open, and otherwise for a file that isn't a readable PDF, or when `signal` stops it.
 */
export async function pdfPages(pdf: Uint8Array, most = MOST_PAGES, engine?: Engine, o: { signal?: AbortSignal; until?: number } = {}): Promise<{ pages: Uint8Array[]; total: number; texts: PageText[] }> {
  o.signal?.throwIfAborted();
  const folder = pdfjs();
  const own = engine ? null : await webkit.launch({ env: browserEnv() }), browser = engine ?? own!;
  const context = await browser.newContext({ viewport: { width: WIDTH, height: 800 }, acceptDownloads: false, serviceWorkers: "block" });
  try {
    await context.route("**/*", (route) => servePdf(route, pdf, folder));
    await context.routeWebSocket(/.*/, (ws) => void ws.close());
    const tab = await context.newPage();
    await tab.goto(`https://${PDF_HOST}/`);
    const left = () => ((o.until ?? Infinity) - Date.now()) / 1000;
    // Counting the pages is quick, so it gets a few seconds even when the time is up.
    const total = await within(Math.min(OPEN_SECONDS, Math.max(5, left())), tab.evaluate<number | null>(OPEN), o.signal);
    if (total === null) throw new Error(LOCKED_PDF);
    const pages: Uint8Array[] = [], texts: PageText[] = [];
    for (let n = 1; n <= Math.min(total, most) && left() > 0; n++) {
      const data = await within(Math.min(PAGE_SECONDS, left()), tab.evaluate<string>(`(${DRAW})(${n}, ${WIDTH}, ${TALLEST})`), o.signal).catch((e: unknown) => { if (e instanceof TimeUp) return null; throw e; });
      if (data === null) break;
      pages.push(new Uint8Array(Buffer.from(data.slice(data.indexOf(",") + 1), "base64")));
      const said = await within(Math.max(0, Math.min(TEXT_SECONDS, left())), tab.evaluate<PageText>(`(${WORDS})(${n}, ${PAGE_TEXT * 10}, ${LINE_WORDS})`), o.signal).catch(() => { o.signal?.throwIfAborted(); return null; });
      texts.push(said ? { ...said, text: cutText(said.text, PAGE_TEXT) } : { text: "", smallest: null });
    }
    return { pages, total, texts };
  } finally { await context.close().catch(() => {}); await own?.close().catch(() => {}); }
}
