// A shared link's page as a PDF, for whoever has the link. It holds what the page shows and nothing else, and once made it is kept for a day, since making one takes the runner up to a minute.
import "server-only";
import { createHash } from "node:crypto";
import { cleanParts, criticsHtml, inLanguage, reportHtml, withoutCompetitors } from "@climbos/engine";
import { called } from "@/lib/called";
import { modelsBy } from "./chat-held";
import { cloud } from "./cloud";
import { criticFace, reviewOf } from "./critics";
import { lost } from "./lost";
import { brandOf, facesOf, pdfOf, reportResponse, withPictures } from "./report";
import { studyHtml } from "./study-html";
import { assemble } from "./tests";
import { workPage } from "./works";

type At = { share: string; host: string | null; pass?: string };
type Page = { make: (picture: (name: string) => string | undefined) => string; load: (name: string) => Promise<string | null>; what: string };
/** The page as it is printed, or why there is none: "locked" before the password. */
async function pageOf(at: At, language?: string): Promise<Page | "locked" | null> {
  const none = async () => null, found = await cloud("shares.view", { ...at, ...(language ? { language } : {}) });
  if (found) {
    if ("locked" in found) return "locked";
    if (!found.download) return null;
    const brand = await brandOf(found.brand);
    if ("study" in found && found.study) {
      const { study } = found, reports = await Promise.all(study.parts.map((p) => cloud("shares.part", { ...at, uuid: p.uuid }))), parts = study.parts.flatMap((p, n) => { const r = reports[n]; return r ? [{ name: p.name, set: p.set, uuid: p.uuid, run: assemble(r) }] : []; });
      return parts.length ? { what: "report", load: none, make: () => studyHtml(parts, { host: called(study), weight: study.weight, matching: study.matching, brand, date: new Date(study.createdAt).toISOString() }) } : null;
    }
    if (!("body" in found)) return null;
    const run = found.hidesNames ? withoutCompetitors(assemble(found)) : assemble(found), face = await facesOf(run), words = found.words ? (JSON.parse(found.words) as Record<string, string>) : null;
    return {
      what: "report", load: (name) => cloud("shares.image", { ...at, name }),
      make: (pic) => { const html = reportHtml(run, { brand, face, fromAd: found.fromAd, pdf: true, ...(words ? { timeZone: "UTC" } : {}), parts: cleanParts(found.parts), picture: (name, use) => (use === "step" ? "" : (pic(name) ?? "")) }); return words ? inLanguage(html, words, language!) : html; },
    };
  }
  const review = await cloud("reviews.view", at);
  if (review) {
    if ("locked" in review) return "locked";
    if (!review.download) return null;
    const brand = await brandOf(review.brand);
    return { what: "review", load: (name) => cloud("reviews.sharedImage", { ...at, name }), make: (pic) => criticsHtml(reviewOf(review), { brand, pdf: true, model: modelsBy(review.made), face: criticFace, picture: (id) => (review.shots.includes(id) ? pic(id) : undefined) }) };
  }
  const work = await cloud("desk.view", at);
  if (!work) return null;
  if ("locked" in work) return "locked";
  const html = work.download ? workPage(work, { brand: await brandOf(work.brand), pdf: true }) : null;
  return html === null ? null : { what: "result", load: none, make: () => html };
}
/** What the file is called after: the page's own title. A test can have another name inside the team, which is nobody else's business. */
const titled = (html: string) => (/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "").replace(/&(amp|lt|gt|quot|#39);/g, (_, c: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[c]!).replace(/[/\\:*?"<>|\p{Cc}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Shared";

/** The PDF. Null when this link gives out none. */
export async function linkFile(at: At, language?: string): Promise<Response | "locked" | null> {
  const page = await pageOf(at, language);
  if (page === null || page === "locked") return page;
  // Pictures stand in it by name: the same name is always the same picture, so they needn't be fetched to know the page.
  const plain = page.make((name) => name), hash = createHash("sha256").update(plain).digest("base64url"), name = titled(plain), kept = await cloud("links.file", { ...at, hash });
  if (!kept) return null;
  const old = kept.url ? await fetch(kept.url, { cache: "no-store" }).catch(() => null) : null;
  if (old?.ok) return reportResponse(new Uint8Array(await old.arrayBuffer()), name, "pdf", page.what);
  const where = await cloud("links.makeFile", at), pdf = await pdfOf(await withPictures(page.make, page.load));
  // One that can't be kept is still good for whoever waits for it.
  try {
    const sent = await fetch(where, { method: "POST", headers: { "content-type": "application/pdf" }, body: pdf });
    if (!sent.ok) throw new Error(`The store answered ${sent.status}`);
    await cloud("links.keepFile", { ...at, hash, file: ((await sent.json()) as { storageId: string }).storageId as never });
  } catch (e) { lost("keep a link's PDF", e); }
  return reportResponse(pdf, name, "pdf", page.what);
}
/** Puts the link to the PDF at the top of a shared page. A translated page has no word for "Download", and everybody knows "PDF". */
export const withFile = (html: string, path: string, language?: string) => html.replace(/<main\b[^>]*>/, (main) => `${main}<style>.link-file{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px 12px;font-size:13px;margin:0 0 16px}@media print{.link-file{display:none}}</style><p class=link-file>${language ? "" : "<span class=muted>It can take up to a minute</span>"}<a href="${path}/report.pdf${language ? `?lang=${language}` : ""}">${language ? "PDF" : "Download as PDF"}</a></p>`);
