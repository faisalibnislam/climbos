// The report as one page: for exports, shared links, the API and MCP.
import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { landing } from "@climbos/cloud/same";
import type { Result } from "@climbos/cloud/client";
import { accessHtml, campaign, campaignHtml, faceOf, inLanguage, journey, journeyHtml, languages, namesIn, phrases, reportHtml, reportTexts, slidesHtml, versusHtml, withoutCompetitors, type Brand, type BrandFont, FONTS, type FontId, lookOn, type ReportPart, type Run } from "@climbos/engine";
import type { Drawn, Look, Picture } from "@climbos/engine/brand";
import { faceFile } from "./faces";
import { AD_UNFINISHED } from "@climbos/cloud/journeys";
import { brokenParts } from "@/lib/campaign";
import { isOver, journeyNow } from "@/lib/journey";
import { mergedRun } from "@/lib/study";
import { namesOfSides } from "@/lib/side-names";
import { cloud, CloudError, env } from "./cloud";
import { seen } from "./look-files";
import { studyHtml } from "./study-html";
import { assemble, teamOf } from "./tests";
import { called, filedAs } from "@/lib/called";

type StoredBrand = Result<"web", "shares.brand">;
const dataUrl = async (url: string | null, type: string) => {
  const r = url ? await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) }).catch(() => null) : null;
  return r?.ok ? `data:${type};base64,${Buffer.from(await r.arrayBuffer()).toString("base64")}` : undefined;
};
/** One of the fonts climbOS serves, from the web app's own files, which next.config.ts sends along with the server. Undefined for one that isn't there: then the page shows the next font in the family. */
export async function fontFile(id: FontId): Promise<BrandFont | undefined> {
  const font = Object.hasOwn(FONTS, id) ? FONTS[id]! : null;
  const of = async (file: string | null | undefined) => { const bytes = file ? await readFile(path.join(/* turbopackIgnore: true */ process.cwd(), "public", "fonts", file)).catch(() => null) : null; return bytes ? `data:font/woff2;base64,${bytes.toString("base64")}` : undefined; };
  const [src, bold] = await Promise.all([of(font?.file), of(font?.bold)]);
  return font && src ? { name: font.name, src, ...(bold ? { bold } : {}) } : undefined;
}
const bytesOf = async (url: string | undefined) => { const r = url ? await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) }).catch(() => null) : null; return r?.ok ? { bytes: Buffer.from(await r.arrayBuffer()), type: r.headers.get("content-type") ?? "" } : null; };
/** The fonts a look uses, each as part of the page. */
async function fontsOf(b: NonNullable<StoredBrand>, look: Look) {
  const of = async (part: "heading" | "text"): Promise<BrandFont | undefined> => {
    if (look[part] !== "own") return await fontFile(look[part]);
    const own = b.fonts[part], file = await bytesOf(own?.url);
    return own && file ? { name: own.name, src: `data:${/^font\/[\w+-]+/.exec(file.type)?.[0] ?? "font/woff2"};base64,${file.bytes.toString("base64")}` } : undefined;
  }, [heading, text] = await Promise.all([of("heading"), of("text")]);
  return { ...(heading ? { heading } : {}), ...(text ? { text } : {}) };
}
/** The pictures a look shows, three times as sharp as they stand on the page and no larger, so a page with all of them stays small. */
async function picturesOf(b: NonNullable<StoredBrand>, look: Look) {
  const { show, height } = look.logo, used: Picture[] = [...(show === "name" ? [] : show === "wide" ? ["wide", "wideDark"] as const : ["square", "squareDark"] as const), ...(look.header === "banner" ? ["banner"] as const : [])], logos: Partial<Record<Picture, string>> = {}, drawn: Partial<Record<Picture, Drawn>> = {};
  await Promise.all(used.map(async (name) => {
    const file = await bytesOf(b.pictures[name]);
    if (!file) return;
    try {
      const small = await sharp(file.bytes).resize({ ...(name === "banner" ? { width: 1600 } : { width: 1260, height: height * 3 }), fit: "inside", withoutEnlargement: true }).webp({ quality: 90 }).toBuffer();
      // Those that were stored before they were measured are measured now.
      drawn[name] = b.drawn[name] ?? (await seen(file.bytes)); logos[name] = `data:image/webp;base64,${small.toString("base64")}`;
    } catch { /* Not a picture any more: the name stands there. */ }
  }));
  return { logos, drawn };
}
/** A team's branding with its files inside. `at` is the address of a shared page, which serves the icon and the preview picture itself: Safari shows no icon that is part of a page, and a chat app has to open the picture. */
export async function brandOf(b: StoredBrand, at?: string): Promise<Brand | null> {
  if (!b) return null;
  const base = { company: b.company, color: b.color, website: b.website, footer: b.footer }, look = lookOn({ ...base, look: b.look, logos: b.pictures }), icon = b.pictures?.icon ?? (look ? b.pictures.square : undefined);
  const [logo, own, fonts, tab] = await Promise.all([look ? undefined : dataUrl(b.logo, "image/png"), look ? picturesOf(b, look) : {}, look ? fontsOf(b, look) : undefined, at || !icon ? undefined : dataUrl(icon, "image/png")]);
  const shown = at && icon ? `${new URL(at).pathname}/icon.png` : tab, preview = at && b.pictures?.preview ? `${at}/preview.png` : undefined;
  return { ...base, ...(look ? { look, ...own, fonts } : { logo }), ...(shown ? { icon: shown } : {}), ...(preview ? { preview } : {}) };
}
/** Collects the pictures a page asks for, so they travel inside the file. */
export async function withPictures(make: (picture: (name: string) => string | undefined) => string, load: (name: string) => Promise<string | null>) {
  const wanted = new Set<string>();
  make((name) => { wanted.add(name); return undefined; });
  const names = [...wanted], found = new Map<string, string>();
  await Promise.all(Array.from({ length: 8 }, async () => { for (let n = names.pop(); n; n = names.pop()) { const d = await dataUrl(await load(n).catch(() => null), "image/jpeg"); if (d) found.set(n, d); } }));
  return make((name) => found.get(name));
}
/** Visitors' pictures as part of the page, so a team's own report names no address of climbOS. */
export async function facesOf(run: Run) {
  const files = await Promise.all([...new Set(run.visits.map((v) => faceOf(v.persona)))].map(async (id) => {
    const file = await faceFile(id, 128);
    return [id, file ? `data:image/webp;base64,${Buffer.from(file).toString("base64")}` : undefined] as const;
  }));
  const found = new Map(files);
  return (id: string) => found.get(id);
}
/** The report this one is compared with, as the runner that played it found it. */
async function previousOf(who: Who, uuid: string): Promise<Run | undefined> {
  const before = await cloud("runs.previous", { ...who, uuid });
  return before ? assemble(await cloud("runs.get", { ...who, uuid: before })) : undefined;
}
/** The panel's earlier test of the same kind, for a report a panel played. */
async function panelBefore(who: Who, uuid: string, run: Run): Promise<Run | undefined> {
  const before = run.setup.remembers ? await cloud("panels.previous", { token: who.token, team: await teamOf(who), uuid }) : null;
  return before ? assemble(await cloud("runs.get", { ...who, uuid: before })) : undefined;
}
type Who = { token: string; team: Parameters<typeof cloud<"runs.get">>[1]["team"] };
/** Every export gives back its page and, as `host`, what the file is called after: the website, or the title of anything else. */
export async function exportHtml(who: Who, uuid: string, o: { pdf: boolean; timeZone?: string; language?: string; parts?: ReportPart[] }) {
  const stored = await cloud("runs.get", { ...who, uuid });
  if (stored.status !== "finished") throw new CloudError("invalid", "The report is ready when the test has finished.");
  const words = o.language ? await wordsOf(who, uuid, o.language) : null;
  const run = assemble(stored), [brand, face, previous, panel] = await Promise.all([cloud("shares.brand", { ...who, report: true }).then(brandOf), facesOf(run), previousOf(who, uuid), panelBefore(who, uuid, run)]);
  const html = await withPictures((pic) => reportHtml(run, { brand, face, previous, panel, fromAd: landing(stored), pdf: o.pdf, timeZone: words ? "UTC" : o.timeZone, parts: o.parts, picture: (name, use) => (o.pdf && use === "step" ? "" : (pic(name) ?? "")) }), (name) => cloud("runs.image", { ...who, uuid, name }));
  return { html: words ? inLanguage(html, words, o.language!) : html, host: filedAs(stored, run.setup.subject) };
}
/** The report as a slide deck, with the team's branding. Each top finding brings its screenshot. */
export async function exportSlides(who: Who, uuid: string, o: { timeZone?: string; parts?: ReportPart[] }) {
  const stored = await cloud("runs.get", { ...who, uuid });
  if (stored.status !== "finished") throw new CloudError("invalid", "The report is ready when the test has finished.");
  const run = assemble(stored), [brand, face] = await Promise.all([cloud("shares.brand", { ...who, report: true }).then(brandOf), facesOf(run)]);
  const html = await withPictures((pic) => slidesHtml(run, { brand, face, fromAd: landing(stored), timeZone: o.timeZone, parts: o.parts, picture: (name) => pic(name) ?? "" }), (name) => cloud("runs.image", { ...who, uuid, name }));
  return { html, host: filedAs(stored, run.setup.subject) };
}
async function wordsOf(who: Who, uuid: string, language: string) {
  const stored = await cloud("afterwards.text", { ...who, uuid, key: `language:${language}` });
  if (!stored) throw new CloudError("not_found", "This report isn’t in that language yet.");
  return JSON.parse(stored) as Record<string, string>;
}
/** Every text of a report that has no translation yet, and the ones that have. */
export async function textsOf(who: Who, uuid: string, language: string) {
  if (!languages.some((l) => l.id === language)) throw new CloudError("invalid", "Choose one of the languages.");
  const stored = await cloud("runs.get", { ...who, uuid });
  if (stored.status !== "finished") throw new CloudError("invalid", "The report is ready when the test has finished.");
  const run = assemble(stored);
  const [brand, previous, kept, panel] = await Promise.all([cloud("shares.brand", { ...who, report: true }).then((b) => b && { company: b.company, color: b.color, website: b.website, footer: b.footer, look: b.look }), previousOf(who, uuid), cloud("afterwards.text", { ...who, uuid, key: `language:${language}` }), panelBefore(who, uuid, run)]);
  // A link that hides the competitors' names says some things in other words.
  const hides = run.setup.battle !== undefined && (await cloud("shares.of", { token: who.token, team: await teamOf(who), uuid }))?.hidesNames === true;
  const known = kept ? (JSON.parse(kept) as Record<string, string>) : {};
  const all = new Set(reportTexts(run, { brand, previous, panel, fromAd: landing(stored) }).concat(hides ? phrases(reportHtml(withoutCompetitors(run), { brand, timeZone: "UTC", picture: () => "" }), namesIn(run, brand)) : []));
  return { known, missing: [...all].filter((t) => !Object.hasOwn(known, t)) };
}
/** Both sides of a comparison. An ad and its page are ready once the ad test has finished and the page’s test is over, with or without a report: when nobody clicked, that is the result. */
export async function pairOf(who: Who, pair: string, rows?: Result<"web", "runs.pair">) {
  const [a, b, ...more] = rows ?? (await cloud("runs.pair", { ...who, pair }));
  if (a?.relation === "adToPage") {
    if (!b) throw new CloudError("invalid", "One of the two tests was deleted. Read the report of the other one instead.");
    if (isOver(a) && a.status !== "finished") throw new CloudError("invalid", AD_UNFINISHED);
    if (a.status !== "finished" || !isOver(b)) throw new CloudError("invalid", "The numbers are ready when the ad test has finished and the landing page test is over.");
    return { a: assemble(a), b: assemble(b), more: [], relation: a.relation, host: called(a), sides: [a, b] as const, counted: true, names: undefined };
  }
  if (a?.relation === "campaign") throw new CloudError("invalid", "The parts of a campaign aren’t compared. Read the report of each part.");
  if (!a?.relation || !b || [a, b, ...more].some((r) => r.status !== "finished")) throw new CloudError("invalid", "The comparison is ready when every test has finished.");
  return { a: assemble(a), b: assemble(b), more: more.map(assemble), relation: a.relation, host: called(a), sides: [a, b] as const, counted: [a, b, ...more].every((r) => r.counted !== false), names: a.relation === "versions" ? [...namesOfSides([a, b, ...more]).values()] : undefined };
}
/** Why the page's test ended without a report, though people clicked. */
function brokeOff(ad: Run, page: Run, [a, b]: Awaited<ReturnType<typeof pairOf>>["sides"]) {
  const j = journey(ad, page), now = journeyNow(a, b, j && { ...j, ad });
  return now?.state === "stopped" ? [now.text, now.more].filter(Boolean).join(" ") : undefined;
}
/** A whole campaign as a file, once its ad test has finished and the two after it are over, with or without a report: where people stopped is the result. */
async function exportCampaign(who: Who, rows: Result<"web", "runs.pair">) {
  const [ad, page, emails] = [0, 1, 2].map((n) => rows.find((r) => r.side === n));
  if (!ad || !page || !emails) throw new CloudError("invalid", "One of the three tests was deleted. Read the reports of the others instead.");
  if (isOver(ad) && ad.status !== "finished") throw new CloudError("invalid", AD_UNFINISHED);
  if (![ad, page, emails].every(isOver)) throw new CloudError("invalid", "The numbers are ready when all three tests are over.");
  const [a, b, c] = [assemble(ad), assemble(page), assemble(emails)], [brand, face] = await Promise.all([cloud("shares.brand", { ...who, report: true }).then(brandOf), facesOf(a)]);
  return { html: campaignHtml(a, b, c, { host: called(ad), brand, face, broke: brokenParts(campaign(a, b, c), page, emails) }), host: called(ad) };
}
export async function exportPair(who: Who, pair: string) {
  const rows = await cloud("runs.pair", { ...who, pair });
  if (rows[0]?.relation === "campaign") return await exportCampaign(who, rows);
  const { a, b, more, relation, host, sides, counted, names } = await pairOf(who, pair, rows), [brand, face] = await Promise.all([cloud("shares.brand", { ...who, report: true }).then(brandOf), facesOf(a)]);
  return { html: relation === "adToPage" ? journeyHtml(a, b, { host, brand, face, broke: brokeOff(a, b, sides) }) : versusHtml(a, b, relation, { brand, face, more, counted, names }), host: relation === "adToPage" ? host : filedAs(sides[0], a.setup.subject) };
}
export async function pdfOf(html: string) {
  const r = await fetch(`${env("RUNNER_URL")}/pdf`, { method: "POST", headers: { authorization: `Bearer ${env("RENDER_SECRET")}`, "content-type": "text/html" }, body: html, signal: AbortSignal.timeout(90_000) }).catch(() => null);
  if (!r?.ok) throw new CloudError("server", "The PDF couldn’t be made. Try again in a minute.");
  return new Uint8Array(await r.arrayBuffer());
}
/** Safe in a download header, whatever the name contains. */
export const fileName = (name: string, ext: string, what = "report") => `${name.replace(/[^\w.-]/g, "_")}-${what}.${ext}`;
/** A name in other letters, or with spaces, is sent a second time as it is written. Older programs read the first one. */
const written = (name: string, ext: string, what: string) => (/^[\w.-]*$/.test(name) ? "" : `; filename*=UTF-8''${encodeURIComponent(`${name} ${what}.${ext}`).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`);
export function reportResponse(body: string | Uint8Array<ArrayBuffer>, host: string, format: "pdf" | "html", what = "report") {
  return new Response(body, { headers: { "content-type": format === "pdf" ? "application/pdf" : "text/html; charset=utf-8", "content-disposition": `attachment; filename="${fileName(host, format, what)}"${written(host, format, what)}`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
}
/** The accessibility report of a website test, or of all audiences of a study at once. */
export async function exportAccess(who: Who, uuid: string, study = false) {
  const [brand, { run, host }] = await Promise.all([cloud("shares.brand", { ...who, report: true }).then(brandOf), study ? studyParts(who, uuid).then((s) => ({ run: mergedRun(s.parts, s.study.weight, s.study.matching), host: called(s.study) })) : cloud("runs.get", { ...who, uuid }).then((s) => {
    if (s.status !== "finished") throw new CloudError("invalid", "The report is ready when the test has finished.");
    return { run: assemble(s), host: called(s) };
  })]);
  const html = accessHtml(run, brand);
  if (!html) throw new CloudError("invalid", "Only a website’s test has an accessibility report.");
  return { html, host };
}
async function studyParts(who: Who, uuid: string) {
  const study = await cloud("studies.get", { ...who, uuid });
  if (study.audiences.some((a) => a.test && a.test.status !== "finished")) throw new CloudError("invalid", "The combined report is ready when every audience has finished.");
  const parts = await Promise.all(study.audiences.filter((a) => a.test).map(async (a) => ({ name: a.name, set: a.set, uuid: a.run, run: assemble(await cloud("runs.get", { ...who, uuid: a.run })) })));
  if (!parts.length) throw new CloudError("not_found", "None of this study’s tests are left.");
  return { study, parts };
}
/** The combined report of an audience test, once every audience has finished. */
export async function exportStudy(who: Who, uuid: string, timeZone?: string) {
  const [brand, { study, parts }] = await Promise.all([cloud("shares.brand", { ...who, report: true }).then(brandOf), studyParts(who, uuid)]);
  return { html: studyHtml(parts, { host: called(study), weight: study.weight, matching: study.matching, brand, date: new Date(study.createdAt).toISOString(), timeZone }), host: filedAs(study, parts[0]!.run.setup.subject) };
}
