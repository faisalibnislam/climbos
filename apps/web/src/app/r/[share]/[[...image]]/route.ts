// A shared report, a shared review by the marketing critics or a shared result of a desk tool: one page without scripts. On a team's own address it lives at the root (see proxy.ts).
import { cleanParts, criticsHtml, inLanguage, languages, reportHtml, withoutCompetitors } from "@climbos/engine";
import { cloud, CloudError } from "@/server/cloud";
import { criticFace, reviewOf } from "@/server/critics";
import { workPage } from "@/server/works";
import { modelsBy } from "@/server/chat-held";
import { brandOf, facesOf } from "@/server/report";
import { askFor, goTo, letIn, passOf, pathOf } from "@/server/share-door";
import { linkFile, withFile } from "@/server/share-file";
import { mayServe } from "@/server/share-images";
import { studyHtml } from "@/server/study-html";
import { assemble } from "@/server/tests";
import { lost } from "@/server/lost";
import { called } from "@/lib/called";

const missing = () => new Response("<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Not found</title><body style='font:16px system-ui;display:grid;place-items:center;min-height:90vh;margin:0;padding:0 20px;color:#333'><main><h1 style='font:inherit;margin:0'>This report isn’t here. The link may have been turned off.</h1></main>", { status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });

/** climbOS's own trouble. The page belongs to the team whose link it is, so it names nobody. */
const later = () => new Response("<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Not available right now</title><body style='font:16px system-ui;display:grid;place-items:center;min-height:90vh;margin:0;padding:0 20px;color:#333'><main><h1 style='font:inherit;margin:0'>This page can’t be loaded right now. Try again in a minute.</h1></main>", { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "retry-after": "60", "x-robots-tag": "noindex, nofollow" } });

/** Making a PDF can take a minute. */
export const maxDuration = 120;
const tooOften = () => new Response("<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Not available right now</title><body style='font:16px system-ui;display:grid;place-items:center;min-height:90vh;margin:0;padding:0 20px;color:#333'><main><h1 style='font:inherit;margin:0'>This PDF was asked for many times. Try again in an hour.</h1></main>", { status: 429, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "retry-after": "3600", "x-robots-tag": "noindex, nofollow" } });

type At = { params: Promise<{ share: string; image?: string[] }> };
export async function GET(request: Request, at: At) {
  try { return await answer(request, at); } catch (e) { lost("shared report", e); return later(); }
}
const asked = (request: Request) => { const lang = new URL(request.url).searchParams.get("lang"); return languages.find((l) => l.id === lang)?.id; };
const homeOf = (share: string, host: string | null, language?: string) => `${pathOf(share, host)}${language ? `?lang=${language}` : ""}`;
/** The password page sends its form to the address it stands at. */
export async function POST(request: Request, { params }: At) {
  try {
    const { share, image } = await params, host = request.headers.get("x-report-host");
    return /^[\w-]{20,64}$/.test(share) && !image ? ((await letIn(request, { share, host }, homeOf(share, host, asked(request)))) ?? missing()) : missing();
  } catch (e) { lost("shared report", e); return later(); }
}
async function answer(request: Request, { params }: At) {
  const { share, image } = await params, host = request.headers.get("x-report-host"); // set by proxy.ts, which drops any sent from outside
  const pass = passOf(request), language = asked(request);
  if (!/^[\w-]{20,64}$/.test(share) || (image && image.length > 1)) return missing();
  if (image?.[0] === "report.pdf") {
    const file = await linkFile({ share, host, ...pass }, language).catch((e: unknown) => { if (e instanceof CloudError && e.code === "slow_down") return tooOften(); throw e; });
    return file === "locked" ? goTo(homeOf(share, host, language)) : (file ?? missing());
  }
  if (image) {
    // The team's own icon and preview picture, for the browser's tab and for a message with the link.
    const own = /^(icon|preview)\.png$/.exec(image[0]!)?.[1] as "icon" | "preview" | undefined;
    if (own) return await picture(await cloud("shares.picture", { share, host, picture: own }), {}, "image/png");
    // A review's screens are S1, S2 and so on, which no report's pictures are. A rival's, such as R1, is never here.
    const screen = /^S\d{1,2}$/.test(image[0]!) ? await cloud("reviews.sharedImage", { share, host, ...pass, name: image[0]! }) : null;
    if (screen) return await picture(screen, pass);
    // Only pictures the link's visible parts show: hiding the visitors hides their screenshots too.
    const shown = await mayServe(`${host ?? ""}|${share}`, image[0]!, async () => {
      const found = await cloud("shares.view", { share, host, ...pass });
      if (!found) return null;
      if ("study" in found && found.study) return "all"; // a combined link shows every part; the cloud checks each test is the study's
      return "body" in found ? { run: assemble(found), parts: found.parts ?? null, hidesNames: found.hidesNames } : null;
    });
    if (!shown) return new Response(null, { status: 404 });
    return await picture(await cloud("shares.image", { share, host, ...pass, name: image[0]! }), pass);
  }
  const at = `${host ? `https://${host}` : `${new URL(request.url).origin}/r`}/${share}`;
  const found = await cloud("shares.view", { share, host, language, ...pass });
  if (!found) return await critics(share, host, at, pass);
  if ("locked" in found) return await askFor(found.brand);
  const file = (html: string, lang?: string) => (found.download ? withFile(html, pathOf(share, host), lang) : html);
  if ("study" in found && found.study) {
    // Each audience's report is its own read: together they can be more than one read may carry.
    const { study } = found, reports = await Promise.all(study.parts.map((p) => cloud("shares.part", { share, host, ...pass, uuid: p.uuid })));
    const parts = study.parts.flatMap((p, n) => { const r = reports[n]; return r ? [{ name: p.name, set: p.set, uuid: p.uuid, run: assemble(r) }] : []; });
    if (!parts.length) return missing();
    return page(file(studyHtml(parts, { host: called(study), weight: study.weight, matching: study.matching, brand: await brandOf(found.brand, at), date: new Date(study.createdAt).toISOString() })));
  }
  if (!("body" in found)) return missing();
  const base = host ? `/${share}` : `/r/${share}`, run = found.hidesNames ? withoutCompetitors(assemble(found)) : assemble(found), [brand, face] = await Promise.all([brandOf(found.brand, at), facesOf(run)]), html = reportHtml(run, { brand, face, fromAd: found.fromAd, picture: (name) => `${base}/${name}`, ...(found.words ? { timeZone: "UTC" } : {}), parts: cleanParts(found.parts) })
    // A saved report carries its pictures inside, so its own rule allows nothing else. Here they come from this address.
    .replace("img-src data:", "img-src 'self' data:"), shown = found.words ? inLanguage(html, JSON.parse(found.words) as Record<string, string>, language!) : html;
  return page(file(shown, found.words ? language : undefined));
}
/** Whoever had to give a password may be at somebody else's computer, so the browser keeps no picture for them. */
async function picture(url: string | null, { pass }: { pass?: string }, type = "image/jpeg") {
  const file = url ? await fetch(url, { cache: "no-store" }).catch(() => null) : null;
  return file?.ok ? new Response(file.body, { headers: { "content-type": type, "cache-control": pass ? "private, no-store" : "private, max-age=3600", "x-content-type-options": "nosniff" } }) : new Response(null, { status: 404 });
}
/** The same address opens a review when no report has it, and what a desk tool made when no review has it. */
async function critics(share: string, host: string | null, at: string, pass: { pass?: string }) {
  const found = await cloud("reviews.view", { share, host, ...pass }), file = (html: string, download: boolean) => page(download ? withFile(html, pathOf(share, host)) : html);
  if (!found) {
    const work = await cloud("desk.view", { share, host, ...pass });
    if (work && "locked" in work) return await askFor(work.brand);
    const html = work && workPage(work, { brand: await brandOf(work.brand, at) });
    return html ? file(html, work.download) : missing();
  }
  if ("locked" in found) return await askFor(found.brand);
  return file(criticsHtml(reviewOf(found), { brand: await brandOf(found.brand, at), model: modelsBy(found.made), face: criticFace, picture: (id) => (found.shots.includes(id) ? `${host ? `/${share}` : `/r/${share}`}/${id}` : undefined) }).replace("img-src data:", "img-src 'self' data:"), found.download);
}
/** What a page of a result may load, in the page itself. */
const RULE = /(http-equiv="?Content-Security-Policy"? content="default-src 'none'; img-src) (?:'self' )?data:([^"]*)/;
function page(html: string) {
  // The team's icon comes from this address too. A font is part of the page, and only a page that has one may load any.
  const shown = /<link rel="icon" href="\//.test(html.slice(0, 2000)) ? html.replace(RULE, "$1 'self' data:$2") : html, fonts = RULE.exec(shown)?.[2]?.includes("font-src data:") ? "; font-src data:" : "";
  return new Response(shown, { headers: {
    "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
    "content-security-policy": `default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'${fonts}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  } });
}
