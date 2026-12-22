// The words and pictures of a PowerPoint or Word file. The file is a zip of XML from someone nobody knows, so nothing of it is unpacked
// or read in the runner's own process: that happens in a WebKit window of its own, which reaches nothing but the file, part by part with limits.
import { cutText, fitDoc, MOST_CELLS, MOST_DOC_PICTURES, MOST_ROWS, MOST_SHEETS, sheetsOf, type Doc, type DocBlock, type DocSheet } from "@climbos/engine";
import { MOST_PART, officeInfo, officeRefusal, pictureSize, typed, wanted, zipParts } from "@climbos/scenes";
import { webkit, type Browser as Engine, type Page, type Route } from "playwright";
import { TINY_DECK } from "./tiny-deck.ts";
import { TimeUp, within } from "./within.ts";

/** Said when a document can't be read: it is missing, came too late, isn't what it claims to be, or has nothing in it. */
export const UNREAD_DOC = "The file couldn’t be read. Export it as a PDF and start a new test.";

const HOST = "office.climbos.invalid";
const ALL_SECONDS = 60, PART_SECONDS = 10;
/** The most characters and blocks read from a Word file. That is far more than the pages shown, so the rest can still be counted. */
const MOST_READ = 400_000, MOST_BLOCKS_READ = 10_000;

async function serve(route: Route, file: Uint8Array) {
  const url = new URL(route.request().url());
  if (url.hostname !== HOST) return await route.abort("blockedbyclient");
  if (url.pathname === "/") return await route.fulfill({ contentType: "text/html", body: "<!doctype html><title>File</title>" });
  if (url.pathname === "/file") return await route.fulfill({ contentType: "application/octet-stream", body: Buffer.from(file) });
  return await route.abort("blockedbyclient");
}

// The script for the page, kept as text: it runs in WebKit, not here. It only ever sees the parts it is sent the place of.
const READER = String.raw`(async () => {
  const LIMITS = { chars: ${MOST_READ}, blocks: ${MOST_BLOCKS_READ}, rows: ${MOST_ROWS}, cells: ${MOST_CELLS} };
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

  // The parts a part points to, by id. One outside the file is never among them.
  const links = (name) => {
    const root = xml(name), folder = name.replace(/_rels\/[^/]*$/, ""), out = new Map();
    for (const r of root ? root.children : []) {
      if (attr(r, "TargetMode").toLowerCase() === "external") continue;
      const to = attr(r, "Target"), path = [];
      for (const bit of (to.startsWith("/") ? to : folder + to).split("/")) { if (bit === "..") path.pop(); else if (bit && bit !== ".") path.push(bit); }
      out.set(attr(r, "Id"), path.join("/"));
    }
    return out;
  };

  const text = (s) => s.replace(/[ \t]+/g, " ").split("\n").map((l) => l.trim()).join("\n").trim().slice(0, LIMITS.chars).toWellFormed();
  // Text that was deleted, moved away, hidden or is only a code isn't on the page. What is drawn inside a paragraph is read on its own.
  const UNSAID = new Set(["pPr", "rPr", "endParaRPr", "del", "moveFrom", "delText", "instrText", "delInstrText", "rt", "drawing", "pict", "object", "sectPr", "sdtPr", "sdtEndPr", "tblPr", "trPr", "tcPr"]);
  const hidden = (r) => { const v = kid(r, "rPr", "vanish"); return Boolean(v) && !["0", "false", "off"].includes(attr(v, "val")); };
  const said = (e) => {
    let s = "";
    for (const c of inner(e)) {
      const n = c.localName;
      if (UNSAID.has(n) || (n === "r" && hidden(c))) continue;
      s += n === "t" ? c.textContent : n === "tab" ? " " : n === "br" || n === "cr" ? "\n" : n === "noBreakHyphen" ? "-" : said(c);
    }
    return s;
  };
  // A picture that isn't in the file, or is drawn in a way nobody can show here, keeps its place under this name.
  const NONE = "none";
  const blip = (b, map, alt) => ({ t: "pic", name: map.get(attr(b, "embed", true) || attr(b, "id", true)) || NONE, alt });
  const table = (rows) => ({ t: "table", rows: rows.slice(0, LIMITS.rows).map((r) => r.slice(0, LIMITS.cells)) });

  // ---- A deck
  const order = (main, rels) => {
    const root = xml(main), map = links(rels), list = root && kid(root, "sldIdLst");
    return root && { slides: (list ? inner(list) : []).map((s) => map.get(attr(s, "id", true)) || "") };
  };
  const slide = (name, rels) => {
    const root = xml(name), map = links(rels);
    if (!root) return null;
    if (["0", "false"].includes(attr(root, "show"))) return { hidden: true };
    const blocks = [], tree = kid(root, "cSld", "spTree");
    let title = "";
    const paras = (body) => (body ? inner(body) : []).filter((p) => p.localName === "p");
    const shapes = (e) => {
      for (const s of inner(e)) {
        const own = inner(s).find((c) => c.localName.startsWith("nv")), named = own && kid(own, "cNvPr"), ph = own && kid(own, "nvPr", "ph"), type = attr(ph, "type");
        // The slide's number, date and footer are its furniture.
        if (on(named, "hidden") || ["sldNum", "dt", "ftr"].includes(type)) continue;
        if (s.localName === "grpSp") { shapes(s); continue; }
        const alt = text(attr(named, "descr"));
        if (s.localName === "graphicFrame") {
          const grid = all(s, "tbl")[0];
          if (grid) blocks.push(table(inner(grid).filter((r) => r.localName === "tr").map((r) => inner(r).filter((c) => c.localName === "tc").map((c) => text(paras(kid(c, "txBody")).map(said).join("\n"))))));
          else { const b = all(s, "blip")[0]; blocks.push(b ? blip(b, map, alt) : { t: "pic", name: NONE, alt }); }
          continue;
        }
        const lines = paras(kid(s, "txBody"));
        if (!title && (type === "title" || type === "ctrTitle")) title = text(lines.map(said).join(" ")).replace(/\s+/g, " ");
        else for (const p of lines) {
          const props = kid(p, "pPr"), t = text(said(p)), marks = props ? inner(props).map((c) => c.localName) : [];
          const listed = !marks.includes("buNone") && (marks.some((m) => ["buChar", "buAutoNum", "buBlip"].includes(m)) || Number(attr(props, "lvl")) > 0);
          if (t) blocks.push({ t: listed ? "li" : "p", text: t });
        }
        for (const b of all(s, "blip")) if (b.parentElement.localName !== "buBlip") blocks.push(blip(b, map, alt));
      }
    };
    if (tree) shapes(tree);
    return { title, blocks: [...(title ? [{ t: "h", level: 1, text: title }] : []), ...blocks].slice(0, 1000) };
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
    let chars = 0;
    const full = () => chars > LIMITS.chars || out.length > LIMITS.blocks;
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
        const n = c.localName;
        if (["del", "moveFrom", "pPr", "rPr"].includes(n) || (n === "r" && hidden(c))) continue;
        if (n === "txbxContent") flow(c, to);
        else if (n === "blip" || n === "imagedata") to.push(blip(c, map, alt));
        else if (n === "chart" || n === "relIds") to.push({ t: "pic", name: NONE, alt });
        else drawn(c, to, alt || (n === "inline" || n === "anchor" ? text(attr(kid(c, "docPr"), "descr")) : n === "shape" ? text(attr(c, "alt")) : ""));
      }
    };
    const flow = (e, to) => {
      for (const c of inner(e)) {
        if (full()) return;
        const n = c.localName;
        if (n === "p") {
          const props = kid(c, "pPr"), { level, list } = look(attr(props && kid(props, "pStyle"), "val")), t = text(said(c));
          chars += t.length;
          if (t) to.push(level ? { t: "h", level, text: t } : { t: list || listed(props) ? "li" : "p", text: t });
          drawn(c, to, "");
        } else if (n === "tbl") {
          const rows = deep(c, "tr").slice(0, LIMITS.rows).map((r) => deep(r, "tc").slice(0, LIMITS.cells)), pics = [];
          // One cell around the whole page is a frame and no table.
          if (rows.length === 1 && rows[0].length === 1) { flow(rows[0][0], to); continue; }
          to.push(table(rows.map((r) => r.map((cell) => {
            const inside = [];
            flow(cell, inside);
            pics.push(...inside.filter((b) => b.t === "pic"));
            return inside.flatMap((b) => (b.t === "pic" ? [] : b.t === "table" ? b.rows.map((x) => x.join(" ")) : [b.text])).join("\n");
          }))), ...pics);
        } else if (!UNSAID.has(n)) flow(c, to);
      }
    };
    flow(body, out);
    return { blocks: out, more: full() };
  };

  const base64 = (bytes) => new Promise((yes, no) => { const r = new FileReader(); r.onload = () => yes(r.result.slice(r.result.indexOf(",") + 1)); r.onerror = no; r.readAsDataURL(new Blob([bytes])); });
  window.office = {
    part: async (p) => { const bytes = await unpack(p); if (bytes) parts.set(p.name, bytes); return Boolean(bytes); },
    picture: async (p) => { const bytes = await unpack(p); return bytes && await base64(bytes); },
    order, slide, words,
  };
  return true;
})()`;

type Slide = DocSheet & { hidden?: undefined };
export type Picture = { name: string; mime: string; bytes: Uint8Array };

/**
 * Reads a PowerPoint or Word file: its first 30 slides or pages as words, tables and pictures, and how many there are in all. A picture that can't be
 * shown keeps its place in `doc` under a name `pictures` doesn't have. Throws UNREAD_DOC for a file that may not be opened, before any browser
 * is, and for one that can't be read in time. A slide that can't be read is empty.
 */
export async function officeParts(file: Uint8Array, name: string, engine?: Engine, o: { signal?: AbortSignal; until?: number } = {}): Promise<{ doc: Doc; pictures: Picture[] }> {
  o.signal?.throwIfAborted();
  const info = officeRefusal(file, name, "any") === null ? officeInfo(file) : null;
  if (!info) throw new Error(UNREAD_DOC);
  const until = Math.min(o.until ?? Infinity, Date.now() + ALL_SECONDS * 1000), left = () => (until - Date.now()) / 1000;
  const parts = new Map(wanted(zipParts(file)!, info.kind).map((p) => [p.name, p]));
  const own = engine ? null : await webkit.launch(), browser = engine ?? own!;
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
        // After a crash nothing more can be read, and what wasn't read isn't empty.
        if (fell || left() <= 0) throw e;
        return null;
      }
    };
    const place = (path: string) => { const p = parts.get(path); return p && { name: p.name, at: p.at, packed: p.packed, size: p.size, method: p.method, most: MOST_PART }; };
    const unpack = async (path: string) => { const p = place(path); return p !== undefined && (await step<boolean>("office.part", p)) === true; };
    const linksOf = (path: string) => path.replace(/([^/]*)$/, "_rels/$1.rels");
    await within(Math.min(PART_SECONDS, left()), tab.evaluate(READER), o.signal);

    const main = info.main, links = linksOf(main);
    if (!(await unpack(main))) throw new Error(UNREAD_DOC);
    await unpack(links);
    const sheets: DocSheet[] = [];
    let total = 0;
    if (info.kind === "pptx") {
      const order = await step<{ slides: string[] }>("office.order", main, links);
      if (!order) throw new Error(UNREAD_DOC);
      total = order.slides.length;
      for (const path of order.slides) {
        if (sheets.length >= MOST_SHEETS) break;
        let read: Slide | { hidden: true } | null = null;
        if (await unpack(path)) { await unpack(linksOf(path)); read = await step("office.slide", path, linksOf(path)); }
        // One its owner hid isn't shown to the people the deck is sent to.
        if (read?.hidden) total--;
        // One that can't be read keeps its place, so the slides after it keep their numbers.
        else sheets.push(read ?? { title: "", blocks: [] });
      }
    } else {
      const styles = [...parts.keys()].find((p) => /\/styles\d*\.xml$/.test(p)) ?? "";
      if (styles) await unpack(styles);
      const read = await step<{ blocks: DocBlock[]; more: boolean }>("office.words", main, links, styles);
      if (!read) throw new Error(UNREAD_DOC);
      const pages = sheetsOf(read.blocks);
      total = pages.length + (read.more ? 1 : 0);
      sheets.push(...pages.slice(0, MOST_SHEETS));
    }

    const doc = fitDoc({ sheets, total, embedded: info.embedded, hidden: 0 });
    if (!doc) throw new Error(UNREAD_DOC);
    // Only pictures that are on a slide or a page are unpacked. One that is on many is unpacked once.
    const pictures: Picture[] = [], names = new Map<string, string>();
    for (const b of doc.sheets.flatMap((s) => s.blocks)) {
      if (b.t !== "pic") continue;
      let as = names.get(b.name);
      if (as === undefined) {
        const p = names.size < MOST_DOC_PICTURES ? place(b.name) : undefined, packed = p ? await step<string | null>("office.picture", p) : null;
        const picture = packed ? typed({ name: "", mime: "", bytes: new Uint8Array(Buffer.from(packed, "base64")) }) : null, ok = picture !== null && pictureSize(picture.bytes, picture.mime) !== null;
        as = `pic-${names.size + 1}${ok ? `.${picture.mime.slice("image/".length)}` : ""}`;
        if (ok) pictures.push({ ...picture, name: as });
        names.set(b.name, as);
      }
      b.name = as;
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
