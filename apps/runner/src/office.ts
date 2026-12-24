import { browserEnv } from "./browser.ts";
// The words and pictures of a PowerPoint or Word file. The file is a zip of XML from someone nobody knows, so nothing of it is unpacked
// or read in the runner's own process: that happens in a WebKit window of its own, which reaches nothing but the file, part by part with limits.
import { cutText, fitDoc, MOST_BLOCK_TEXT, MOST_CELLS, MOST_DOC_PICTURES, MOST_EDGE_TEXT, MOST_ROWS, MOST_SHEETS, sheetsOf, type Doc, type DocBlock, type DocSheet } from "@climbos/engine";
import { HIDDEN_SLIDE, MOST_PART, MOST_PARTS, officeInfo, officeRefusal, pictureSize, typed, wanted, zipParts } from "@climbos/scenes";
import { webkit, type Browser as Engine, type Page, type Route } from "playwright";
import { TINY_DECK } from "./tiny-deck.ts";
import { TimeUp, within } from "./within.ts";

/** Said when a document can't be read: it is missing, came too late, isn't what it claims to be, or has nothing in it. */
export const UNREAD_DOC = "The file couldn’t be read. Export it as a PDF and start a new test.";

const HOST = "office.climbos.invalid";
const ALL_SECONDS = 60, PART_SECONDS = 10;
/** How much of a packed slide is unpacked to see whether it is hidden, and how long that may take for all the slides that aren't shown. */
const SLIDE_START = 2048, HIDDEN_MS = 5000;
/** The most characters and blocks read from a Word file. That is far more than the pages shown, so the rest can still be counted. */
const MOST_READ = 400_000, MOST_BLOCKS_READ = 10_000;
/** The most pieces read of one slide, and the most characters of one answer the page gives. A file of a few KB can grow to gigabytes on its way here, so a longer answer is never sent. */
const MOST_PIECES = 1000, MOST_ANSWER = 2_000_000;
/** The most page headers and footers read from a Word file. Most files have six at most. */
const MOST_EDGES = 20;
/** What Playwright says when the page, its window or the browser is gone. */
const GONE = /has been closed|Target closed|crashed/i;

async function serve(route: Route, file: Uint8Array) {
  const url = new URL(route.request().url());
  if (url.hostname !== HOST) return await route.abort("blockedbyclient");
  if (url.pathname === "/") return await route.fulfill({ contentType: "text/html", body: "<!doctype html><title>File</title>" });
  if (url.pathname === "/file") return await route.fulfill({ contentType: "application/octet-stream", body: Buffer.from(file) });
  return await route.abort("blockedbyclient");
}

// The script for the page, kept as text: it runs in WebKit, not here. It only ever sees the parts it is sent the place of.
// It is given the names of the parts that may be read and speaks of a part by its number in that list, so a name in the file never comes back.
const READER = String.raw`(async (known) => {
  const LIMITS = { chars: ${MOST_READ}, blocks: ${MOST_BLOCKS_READ}, rows: ${MOST_ROWS}, cells: ${MOST_CELLS}, text: ${MOST_BLOCK_TEXT}, pieces: ${MOST_PIECES}, slides: ${MOST_PARTS}, answer: ${MOST_ANSWER} };
  const numbers = new Map(known.map((name, i) => [name, String(i)]));
  const file = new Uint8Array(await (await fetch("/file")).arrayBuffer()), parts = new Map();

  // Unpacks one part, or gives null when it is longer than its zip said. The packed bytes go in a little at a time, as WebKit unpacks each piece whole.
  const unpack = async ({ at, packed, size, method, most }) => {
    const raw = file.subarray(at, at + packed), limit = Math.min(size, most);
    if (method === 0) return raw.length <= limit ? raw : null;
    let from = 0;
    const pieces = new ReadableStream({ pull(c) { if (from >= raw.length) return c.close(); c.enqueue(raw.slice(from, from += 4096)); } }, { highWaterMark: 0 });
    const reader = pieces.pipeThrough(new DecompressionStream("deflate-raw")).getReader(), chunks = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > limit) { reader.cancel().catch(() => {}); return null; }
      chunks.push(value);
    }
    const out = new Uint8Array(n);
    let to = 0;
    for (const c of chunks) { out.set(c, to); to += c.length; }
    return out;
  };

  // The numbers of those slides that their owner hid. Only the first bytes of each are unpacked, and one that can't be, or that there is no time for, counts as shown.
  const HIDDEN = ${HIDDEN_SLIDE};
  const hiddenOf = async (slides) => {
    const out = [], until = Date.now() + ${HIDDEN_MS};
    for (const { no, at, packed, method } of slides) {
      if (Date.now() > until) break;
      const raw = file.slice(at, at + Math.min(packed, ${SLIDE_START}));
      let start = raw;
      if (method !== 0) {
        const reader = new ReadableStream({ start(c) { c.enqueue(raw); } }).pipeThrough(new DecompressionStream("deflate-raw")).getReader();
        // Bytes that never unpack to anything give no answer at all.
        start = (await Promise.race([reader.read().catch(() => ({})), new Promise((done) => setTimeout(done, 500, {}))])).value;
        reader.cancel().catch(() => {});
      }
      if (start && HIDDEN.test(new TextDecoder().decode(start.subarray(0, 65536)))) out.push(no);
    }
    return out;
  };

  // An XML part, or null. One that declares a document type or an entity is never parsed.
  const xml = (name) => {
    const bytes = parts.get(name);
    parts.delete(name);
    if (!bytes) return null;
    const code = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
    const text = new TextDecoder(code).decode(bytes);
    if (/<!(?:DOCTYPE|ENTITY)/i.test(text)) return null;
    const doc = new DOMParser().parseFromString(text, "application/xml");
    return doc.getElementsByTagName("parsererror").length ? null : doc.documentElement;
  };

  // PowerPoint and Word write the same names in two sets of namespaces, so names are compared without them.
  const isLink = (a) => (a.namespaceURI || "").endsWith("/relationships");
  const attr = (e, name, link = false) => { for (const a of e ? e.attributes : []) if (a.localName === name && isLink(a) === link) return a.value; return ""; };
  const on = (e, name) => { const v = attr(e, name); return v === "1" || v === "true"; };
  // What Office draws two ways is read once, the newer way.
  const inner = (e) => [...e.children].flatMap((c) => {
    if (c.localName !== "AlternateContent") return [c];
    const one = [...c.children].find((x) => x.localName === "Choice") || c.children[0];
    return one ? inner(one) : [];
  });
  const kid = (e, ...path) => path.reduce((at, name) => at && inner(at).find((c) => c.localName === name), e);
  const all = (e, name) => [...e.getElementsByTagNameNS("*", name)];

  // The numbers of the parts a part points to, by id. One outside the file, or one that may not be read, is never among them.
  const links = (name) => {
    const root = xml(name), folder = name.replace(/_rels\/[^/]*$/, ""), out = new Map();
    for (const r of root ? root.children : []) {
      if (attr(r, "TargetMode").toLowerCase() === "external") continue;
      const to = attr(r, "Target"), path = [];
      for (const bit of (to.startsWith("/") ? to : folder + to).split("/")) { if (bit === "..") path.pop(); else if (bit && bit !== ".") path.push(bit); }
      const no = numbers.get(path.join("/"));
      if (no !== undefined) out.set(attr(r, "Id"), no);
    }
    return out;
  };

  // Text is cut by whole characters. One can be made of any number of marks, so there is a limit to its length too. "short" remembers that something was cut.
  const letters = new Intl.Segmenter("en", { granularity: "grapheme" });
  let short = false;
  const cut = (s, most, units) => {
    if (s.length <= most) return s;
    const some = s.slice(0, units);
    let n = 0, to = 0;
    for (const { index, segment } of letters.segment(some)) {
      const end = index + segment.length;
      // The last one may have been cut in two just now.
      if (n++ === most || (end === units && units < s.length)) break;
      to = end;
    }
    if (to < s.length) short = true;
    return s.slice(0, to);
  };
  const text = (s, most = LIMITS.text, units = most * 20) => cut(s.replace(/[ \t]+/g, " ").split("\n").map((l) => l.trim()).join("\n").trim(), most, units).toWellFormed();
  // A picture's description isn't on the page, so a cut one doesn't make the page shorter.
  const note = (s) => { const was = short, out = text(s); short = was; return out; };
  // A symbol is written as a number in a font of symbols. Those people use most have a character of their own, and any other is shown as a dot.
  const WINGDINGS = { 0x28: "☎", 0x2a: "✉", 0x4a: "☺", 0x6c: "●", 0x6e: "■", 0x6f: "□", 0x71: "❑", 0x75: "◆", 0x76: "❖", 0xa7: "▪", 0xa8: "☐", 0xd8: "➢", 0xdf: "←", 0xe0: "→", 0xe1: "↑", 0xe2: "↓", 0xe8: "➔", 0xf0: "⇨", 0xfb: "✗", 0xfc: "✓", 0xfd: "☒", 0xfe: "☑" };
  const SYMBOL = { 0xa3: "≤", 0xa5: "∞", 0xac: "←", 0xad: "↑", 0xae: "→", 0xaf: "↓", 0xb0: "°", 0xb1: "±", 0xb3: "≥", 0xb4: "×", 0xb7: "•", 0xb8: "÷", 0xb9: "≠", 0xbb: "≈", 0xd2: "®", 0xd3: "©", 0xd4: "™", 0xd6: "√", 0xe5: "∑" };
  [..."ABGDEZHQIKLMNXOPRSTUFCYWabgdezhqiklmnxoprstufcywJVjv"].forEach((c, i) => { SYMBOL[c.charCodeAt(0)] = [..."ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩαβγδεζηθικλμνξοπρστυφχψωϑςϕϖ"][i]; });
  const symbol = (e) => {
    const font = attr(e, "font"), hex = attr(e, "char");
    if (!/^[0-9a-f]{2,6}$/i.test(hex)) return "";
    const code = parseInt(hex, 16), own = code >= 0xf000 && code <= 0xf0ff, low = own ? code - 0xf000 : code, table = /^wingdings$/i.test(font) ? WINGDINGS : /^symbol$/i.test(font) ? SYMBOL : null;
    if (low < 0x20 || low > 0x10ffff || (low >= 0xd800 && low <= 0xdfff)) return "";
    if (table && low <= 0xff) return table[low] || (table === SYMBOL && low < 0x7f ? String.fromCharCode(low) : "•");
    // Any other number kept for a font's own use means nothing without that font.
    return own || /^(?:wingdings|webdings)/i.test(font) || (low >= 0xe000 && low <= 0xf8ff) || low >= 0xf0000 ? "•" : String.fromCodePoint(low);
  };
  // Text that was deleted, moved away, hidden or is only a code isn't on the page. What is drawn inside a paragraph is read on its own.
  const UNSAID = new Set(["pPr", "rPr", "endParaRPr", "del", "moveFrom", "delText", "instrText", "delInstrText", "rt", "drawing", "pict", "object", "sectPr", "sdtPr", "sdtEndPr", "tblPr", "trPr", "tcPr"]);
  const hidden = (r) => { const v = kid(r, "rPr", "vanish"); return Boolean(v) && !["0", "false", "off"].includes(attr(v, "val")); };
  const said = (e) => {
    let s = "";
    for (const c of inner(e)) {
      const n = c.localName;
      if (UNSAID.has(n) || (n === "r" && hidden(c))) continue;
      s += n === "t" ? c.textContent : n === "tab" ? " " : n === "br" || n === "cr" ? "\n" : n === "noBreakHyphen" ? "-" : n === "sym" ? symbol(c) : said(c);
    }
    return s;
  };
  // A picture that isn't in the file, or is drawn in a way nobody can show here, keeps its place under this name.
  const NONE = "none";
  // A chart is numbers and a drawing is lines, not a picture, so neither can be shown. Each keeps its place under its own name, and a shape without words is only counted.
  const CHART = "chart", DRAWING = "drawing";
  const mute = (e) => !all(e, "t").some((t) => t.textContent.trim()) && !["blip", "imagedata", "graphicFrame", "chart", "relIds"].some((n) => all(e, n).length);
  // An arrow, a circle or a freehand line says something without a word. A plain box and a line without a tip are only the page's look.
  const tells = (props) => {
    const form = attr(kid(props, "prstGeom"), "prst"), ends = ["headEnd", "tailEnd"].map((n) => attr(kid(props, "ln", n), "type"));
    if (/^line$|Connector\d?$/.test(form)) return ends.some((t) => t && t !== "none");
    return form ? !["rect", "roundRect"].includes(form) : Boolean(kid(props, "custGeom"));
  };
  const blip = (b, map, alt) => ({ t: "pic", name: map.get(attr(b, "embed", true) || attr(b, "id", true)) || NONE, alt });
  // The rows and cells a table shows, and its block. "cut" says there were more.
  const within = (rows, cellsOf) => { const all = rows.slice(0, LIMITS.rows).map(cellsOf); return { cells: all.map((r) => r.slice(0, LIMITS.cells)), cut: rows.length > LIMITS.rows || all.some((r) => r.length > LIMITS.cells) }; };
  const table = (rows, cut) => ({ t: "table", rows, ...(cut ? { cut } : {}) });

  // ---- A deck
  const order = (main, rels) => {
    const root = xml(main), map = links(rels), list = root && kid(root, "sldIdLst");
    if (!root) return null;
    const every = list ? inner(list) : [];
    return { slides: every.slice(0, LIMITS.slides).map((s) => map.get(attr(s, "id", true)) || ""), total: every.length };
  };
  const slide = (name, rels) => {
    const root = xml(name), map = links(rels);
    if (!root) return null;
    if (["0", "false"].includes(attr(root, "show"))) return { hidden: true };
    const blocks = [], tree = kid(root, "cSld", "spTree");
    let title = "", full = false, drawings = 0;
    short = false;
    const put = (b) => { if (blocks.length < LIMITS.pieces) blocks.push(b); else full = true; };
    const paras = (body) => (body ? inner(body) : []).filter((p) => p.localName === "p");
    const shapes = (e) => {
      for (const s of inner(e)) {
        if (full) return;
        const own = inner(s).find((c) => c.localName.startsWith("nv")), named = own && kid(own, "cNvPr"), ph = own && kid(own, "nvPr", "ph"), type = attr(ph, "type");
        // The slide's number, date and footer are its furniture.
        if (on(named, "hidden") || ["sldNum", "dt", "ftr"].includes(type)) continue;
        // Shapes put together without a word or a picture are one drawing.
        if (s.localName === "grpSp") { if (!mute(s)) shapes(s); else if (all(s, "spPr").some(tells)) drawings++; continue; }
        if (mute(s) && tells(kid(s, "spPr"))) { drawings++; continue; }
        const alt = note(attr(named, "descr"));
        if (s.localName === "graphicFrame") {
          const grid = all(s, "tbl")[0];
          if (grid) {
            const { cells, cut } = within(inner(grid).filter((r) => r.localName === "tr"), (r) => inner(r).filter((c) => c.localName === "tc"));
            put(table(cells.map((r) => r.map((c) => text(paras(kid(c, "txBody")).map(said).join("\n")))), cut));
          } else { const b = all(s, "blip")[0]; put(b ? blip(b, map, alt) : { t: "pic", name: all(s, "chart").length ? CHART : DRAWING, alt }); }
          continue;
        }
        const lines = paras(kid(s, "txBody"));
        if (!title && (type === "title" || type === "ctrTitle")) title = text(lines.map(said).join(" ")).replace(/\s+/g, " ");
        else for (const p of lines) {
          if (full) return;
          const props = kid(p, "pPr"), t = text(said(p)), marks = props ? inner(props).map((c) => c.localName) : [];
          const listed = !marks.includes("buNone") && (marks.some((m) => ["buChar", "buAutoNum", "buBlip"].includes(m)) || Number(attr(props, "lvl")) > 0);
          if (t) put({ t: listed ? "li" : "p", text: t });
        }
        for (const b of all(s, "blip")) { if (full) return; if (b.parentElement.localName !== "buBlip") put(blip(b, map, alt)); }
      }
    };
    if (tree) shapes(tree);
    return { title, blocks: [...(title ? [{ t: "h", level: 1, text: title }] : []), ...blocks], short: short || full, drawings };
  };

  // ---- A Word file
  const listed = (props) => { const n = props && kid(props, "numPr", "numId"); return Boolean(n) && attr(n, "val") !== "0"; };
  const styles = (name) => {
    const root = name && xml(name), out = new Map();
    for (const s of root ? root.children : []) if (s.localName === "style") out.set(attr(s, "styleId"), { name: attr(kid(s, "name"), "val"), based: attr(kid(s, "basedOn"), "val"), list: listed(kid(s, "pPr")) });
    return out;
  };
  const words = (main, rels, styled) => {
    const root = xml(main), map = links(rels), looks = styles(styled), body = root && kid(root, "body"), out = [];
    if (!body) return null;
    let chars = 0, pics = 0, notes = 0, drawings = 0;
    short = false;
    const full = () => chars > LIMITS.chars || out.length > LIMITS.blocks || pics > LIMITS.blocks || notes > LIMITS.chars;
    const picture = (to, b) => { pics++; notes += b.alt.length; to.push(b); };
    // A heading is known by its style's name, which Word writes in English whatever language it speaks, or by the style that one is based on.
    const look = (id) => {
      let list = false;
      for (let i = 0; id && i < 10; i++) {
        const s = looks.get(id), named = /^(?:title|heading)\s*(\d)?/i.exec(id) || (s && /^(?:title|heading)\s*(\d)?/i.exec(s.name));
        if (named) return { level: Math.min(3, Number(named[1] || 1) || 1) };
        list = list || Boolean(s && s.list);
        id = s ? s.based : "";
      }
      return { list };
    };
    const deep = (e, name) => inner(e).flatMap((c) => (c.localName === name ? (kid(c, "trPr", "del") ? [] : [c]) : ["sdt", "sdtContent", "customXml", "ins", "moveTo"].includes(c.localName) ? deep(c, name) : []));
    const drawn = (e, to, alt) => {
      for (const c of inner(e)) {
        if (full()) return;
        const n = c.localName;
        if (["del", "moveFrom", "pPr", "rPr"].includes(n) || (n === "r" && hidden(c))) continue;
        if (n === "txbxContent") flow(c, to);
        else if (n === "blip" || n === "imagedata") picture(to, blip(c, map, alt));
        else if (n === "chart" || n === "relIds") picture(to, { t: "pic", name: n === "chart" ? CHART : DRAWING, alt });
        else if ((n === "wsp" || n === "wgp") && mute(c)) { if (all(c, "spPr").some(tells)) drawings++; }
        else drawn(c, to, alt || (n === "inline" || n === "anchor" ? note(attr(kid(c, "docPr"), "descr")) : n === "shape" ? note(attr(c, "alt")) : ""));
      }
    };
    const flow = (e, to) => {
      for (const c of inner(e)) {
        if (full()) return;
        const n = c.localName;
        if (n === "p") {
          const props = kid(c, "pPr"), { level, list } = look(attr(props && kid(props, "pStyle"), "val")), t = text(said(c), LIMITS.chars, LIMITS.chars);
          chars += t.length;
          if (t) to.push(level ? { t: "h", level, text: t } : { t: list || listed(props) ? "li" : "p", text: t });
          drawn(c, to, "");
        } else if (n === "tbl") {
          const { cells, cut } = within(deep(c, "tr"), (r) => deep(r, "tc")), beside = [];
          // One cell around the whole page is a frame and no table.
          if (cells.length === 1 && cells[0].length === 1) { flow(cells[0][0], to); continue; }
          to.push(table(cells.map((r) => r.map((cell) => {
            const inside = [];
            flow(cell, inside);
            for (const b of inside) if (b.t === "pic") beside.push(b);
            return inside.flatMap((b) => (b.t === "pic" ? [] : b.t === "table" ? b.rows.map((x) => x.join(" ")) : [b.text])).join("\n");
          })), cut), ...beside);
        } else if (!UNSAID.has(n)) flow(c, to);
      }
    };
    flow(body, out);
    return { blocks: out, more: full(), short, drawings };
  };
  // What stands above or below every page, each text once.
  const edges = (names) => ({ text: [...new Set(names.flatMap((name) => { const root = xml(name); return root ? [text(all(root, "p").map(said).join("\n"))] : []; }))].filter(Boolean).join("\n") });

  const base64 = (bytes) => new Promise((yes, no) => { const r = new FileReader(); r.onload = () => yes(r.result.slice(r.result.indexOf(",") + 1)); r.onerror = no; r.readAsDataURL(new Blob([bytes])); });
  // An answer is measured here, before it is sent.
  const sent = (ask) => (...about) => { const answer = ask(...about); return answer && JSON.stringify(answer).length <= LIMITS.answer ? answer : null; };
  window.office = {
    part: async (p) => { const bytes = await unpack(p); if (bytes) parts.set(p.name, bytes); return Boolean(bytes); },
    picture: async (p) => { const bytes = await unpack(p); return bytes && await base64(bytes); },
    order: sent(order), hidden: hiddenOf, slide: sent(slide), words: sent(words), edges: sent(edges),
  };
  return true;
})`;

type Slide = DocSheet & { short: boolean; drawings: number; hidden?: undefined };
export type Picture = { name: string; mime: string; bytes: Uint8Array };

/**
 * Reads a PowerPoint or Word file: its first 30 slides or pages as words, tables and pictures, and how many there are in all. A picture that can't be
 * shown keeps its place in `doc` under a name `pictures` doesn't have. Throws UNREAD_DOC for a file that may not be opened, before any browser
 * is, for one that can't be read in time, and when the window or the browser is gone before the end. A slide that can't be read is empty, and `doc.unread` has its number.
 * `doc.lost` counts the charts and drawings nobody sees: on the slides shown, or in the whole Word file. `doc.trimmed` is set when anything of the slides or pages shown was left out.
 */
export async function officeParts(file: Uint8Array, name: string, engine?: Engine, o: { signal?: AbortSignal; until?: number } = {}): Promise<{ doc: Doc; pictures: Picture[] }> {
  o.signal?.throwIfAborted();
  const info = officeRefusal(file, name, "any") === null ? officeInfo(file) : null;
  if (!info) throw new Error(UNREAD_DOC);
  const until = Math.min(o.until ?? Infinity, Date.now() + ALL_SECONDS * 1000), left = () => (until - Date.now()) / 1000;
  const parts = new Map(wanted(zipParts(file)!, info.kind).map((p) => [p.name, p]));
  const known = [...parts.keys()], named = (no: string) => known[Number(no || NaN)] ?? "";
  const own = engine ? null : await webkit.launch({ env: browserEnv() }), browser = engine ?? own!;
  const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: "block" });
  try {
    await context.route("**/*", (route) => serve(route, file));
    await context.routeWebSocket(/.*/, (ws) => void ws.close());
    const tab: Page = await context.newPage();
    let fell = false;
    tab.on("crash", () => { fell = true; });
    await within(Math.min(PART_SECONDS, left()), tab.goto(`https://${HOST}/`), o.signal);

    /** One step of the reading, or null when it failed. Only the time for the whole file, a crash and a stopped test end it all. */
    const step = async <T>(call: string, ...args: unknown[]): Promise<T | null> => {
      if (left() <= 0) throw new TimeUp();
      try { return await within(Math.min(PART_SECONDS, left()), tab.evaluate<T>(`${call}(${args.map((a) => JSON.stringify(a)).join(",")})`), o.signal); } catch (e) {
        o.signal?.throwIfAborted();
        // Once the page is gone nothing more can be read, and what wasn't read isn't empty.
        if (fell || left() <= 0 || tab.isClosed() || !browser.isConnected() || (e instanceof Error && GONE.test(e.message))) throw e;
        return null;
      }
    };
    const place = (path: string) => { const p = parts.get(path); return p && { name: p.name, at: p.at, packed: p.packed, size: p.size, method: p.method, most: MOST_PART }; };
    const unpack = async (path: string) => { const p = place(path); return p !== undefined && (await step<boolean>("office.part", p)) === true; };
    const linksOf = (path: string) => path.replace(/([^/]*)$/, "_rels/$1.rels");
    await within(Math.min(PART_SECONDS, left()), tab.evaluate(`(${READER})(${JSON.stringify(known)})`), o.signal);

    const main = info.main, links = linksOf(main);
    if (!(await unpack(main))) throw new Error(UNREAD_DOC);
    await unpack(links);
    const sheets: DocSheet[] = [];
    const unread: number[] = [];
    let total = 0, trimmed = false, drawings = 0;
    if (info.kind === "pptx") {
      const order = await step<{ slides: string[]; total: number }>("office.order", main, links);
      if (!order) throw new Error(UNREAD_DOC);
      total = order.total;
      let next = 0;
      while (next < order.slides.length && sheets.length < MOST_SHEETS) {
        const no = order.slides[next++]!;
        const path = named(no);
        let read: Slide | { hidden: true } | null = null;
        if (await unpack(path)) { await unpack(linksOf(path)); read = await step("office.slide", path, linksOf(path)); }
        // One its owner hid isn't shown to the people the deck is sent to.
        if (read?.hidden) total--;
        // One that can't be read keeps its place, so the slides after it keep their numbers.
        else {
          sheets.push(read ?? { title: "", blocks: [] });
          if (!read) unread.push(sheets.length);
          else { if (read.short) trimmed = true; drawings += read.drawings; }
        }
      }
      // Nor is a hidden one after those, which is only looked at to be left out of the count.
      const rest = order.slides.slice(next), looked = [...new Set(rest)].flatMap((no) => { const p = place(named(no)); return p ? [{ no, at: p.at, packed: p.packed, method: p.method }] : []; });
      const off = new Set(looked.length ? await step<string[]>("office.hidden", looked) : []);
      total -= rest.filter((no) => off.has(no)).length;
    } else {
      const styles = [...parts.keys()].find((p) => /\/styles\d*\.xml$/.test(p)) ?? "";
      if (styles) await unpack(styles);
      const read = await step<{ blocks: DocBlock[]; more: boolean; short: boolean; drawings: number }>("office.words", main, links, styles);
      if (!read) throw new Error(UNREAD_DOC);
      const pages = sheetsOf(read.blocks);
      total = pages.length + (read.more ? 1 : 0);
      sheets.push(...pages.slice(0, MOST_SHEETS));
      trimmed = read.short;
      drawings = read.drawings;
    }
    // A table says itself that it had more, so one on a page that isn't shown doesn't count.
    if (sheets.some((s) => s.blocks.some((b) => b.t === "table" && "cut" in b))) trimmed = true;

    const gaps = (name: string) => sheets.reduce((n, s) => n + s.blocks.filter((b) => b.t === "pic" && b.name === name).length, 0), lost = { charts: gaps("chart"), drawings: drawings + gaps("drawing") };
    const doc = fitDoc({ sheets, total, embedded: info.embedded, hidden: 0, trimmed, unread, lost });
    if (!doc) throw new Error(UNREAD_DOC);
    // Only pictures that are on a slide or a page are unpacked. One that is on many is unpacked once.
    const pictures: Picture[] = [], names = new Map<string, string>();
    for (const b of doc.sheets.flatMap((s) => s.blocks)) {
      if (b.t !== "pic") continue;
      let as = names.get(b.name);
      if (as === undefined) {
        const p = names.size < MOST_DOC_PICTURES ? place(named(b.name)) : undefined, packed = p ? await step<string | null>("office.picture", p) : null;
        const picture = packed ? typed({ name: "", mime: "", bytes: new Uint8Array(Buffer.from(packed, "base64")) }) : null, ok = picture !== null && pictureSize(picture.bytes, picture.mime) !== null;
        // The scene says what stood there by this name.
        as = `${b.name === "chart" || b.name === "drawing" ? b.name : "pic"}-${names.size + 1}${ok ? `.${picture.mime.slice("image/".length)}` : ""}`;
        if (ok) pictures.push({ ...picture, name: as });
        names.set(b.name, as);
      }
      b.name = as;
    }
    if (info.kind === "docx") {
      const names: string[] = [];
      for (const path of known.filter((p) => /\/(?:header|footer)\d*\.xml$/.test(p)).slice(0, MOST_EDGES)) if (await unpack(path)) names.push(path);
      const read = names.length ? await step<{ text: string }>("office.edges", names) : null;
      if (read?.text) doc.edges = cutText(read.text, MOST_EDGE_TEXT);
    }
    return { doc, pictures };
  } catch (e) {
    o.signal?.throwIfAborted();
    throw e instanceof Error && e.message === UNREAD_DOC ? e : new Error(UNREAD_DOC, { cause: e });
  } finally {
    // A window still busy with a hostile part may never say it closed.
    await within(5, context.close()).catch(() => {});
    await own?.close().catch(() => {});
  }
}

/** Unpacks a deck of three parts made for the purpose, to prove that the browser here can. Gives how many parts it had. */
export async function tinyOffice(engine?: Engine): Promise<number> {
  const file = new Uint8Array(Buffer.from(TINY_DECK, "base64")), { doc } = await officeParts(file, "tiny.pptx", engine);
  if (doc.sheets[0]?.title !== "climbOS") throw new Error(`The deck’s slide said “${cutText(doc.sheets[0]?.title ?? "", 60)}”.`);
  return zipParts(file)!.length;
}
