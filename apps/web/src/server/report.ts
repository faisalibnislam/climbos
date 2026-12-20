// The report as one page: for exports, shared links, the API and MCP.
import "server-only";
import { faceOf, faceUrl, reportHtml, type Brand, type Run } from "@climbos/engine";
import type { Result } from "@climbos/cloud/client";
import { cloud, CloudError, env } from "./cloud";
import { assemble } from "./tests";

type StoredBrand = Result<"web", "shares.brand">;
const dataUrl = async (url: string | null, type: string) => {
  const r = url ? await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) }).catch(() => null) : null;
  return r?.ok ? `data:${type};base64,${Buffer.from(await r.arrayBuffer()).toString("base64")}` : undefined;
};
export async function brandOf(b: StoredBrand): Promise<Brand | null> {
  return b && { company: b.company, color: b.color, website: b.website, footer: b.footer, logo: await dataUrl(b.logo, "image/png") };
}
/** Collects the pictures a page asks for, so they travel inside the file. */
async function withPictures(make: (picture: (name: string) => string | undefined) => string, load: (name: string) => Promise<string | null>) {
  const wanted = new Set<string>();
  make((name) => { wanted.add(name); return undefined; });
  const names = [...wanted], found = new Map<string, string>();
  await Promise.all(Array.from({ length: 8 }, async () => { for (let n = names.pop(); n; n = names.pop()) { const d = await dataUrl(await load(n).catch(() => null), "image/jpeg"); if (d) found.set(n, d); } }));
  return make((name) => found.get(name));
}
/** Visitors' pictures as part of the page, so a team's own report names no address of climbOS. */
export async function facesOf(run: Run) {
  const files = await Promise.all([...new Set(run.visits.map((v) => faceOf(v.persona)))].map(async (id) => {
    const r = await fetch(faceUrl(id), { cache: "force-cache", signal: AbortSignal.timeout(8000) }).catch(() => null);
    return [id, r?.ok ? `data:image/webp;base64,${Buffer.from(await r.arrayBuffer()).toString("base64")}` : undefined] as const;
  }));
  const found = new Map(files);
  return (id: string) => found.get(id);
}
type Who = { token: string; team: Parameters<typeof cloud<"runs.get">>[1]["team"] };
export async function exportHtml(who: Who, uuid: string, o: { pdf: boolean; timeZone?: string }) {
  const stored = await cloud("runs.get", { ...who, uuid });
  if (stored.status !== "finished") throw new CloudError("invalid", "The report is ready when the test has finished.");
  const run = assemble(stored), [brand, face, list] = await Promise.all([cloud("shares.brand", who).then(brandOf), facesOf(run), cloud("runs.list", { ...who, before: stored.date, limit: 200 })]);
  const before = list.find((r) => r.host === stored.host && r.status === "finished"), previous: Run | undefined = before && assemble(await cloud("runs.get", { ...who, uuid: before.uuid }));
  const html = await withPictures((pic) => reportHtml(run, { brand, face, previous, pdf: o.pdf, timeZone: o.timeZone, picture: (name, use) => (o.pdf && use === "step" ? "" : (pic(name) ?? "")) }), (name) => cloud("runs.image", { ...who, uuid, name }));
  return { html, host: stored.host };
}
export async function pdfOf(html: string) {
  const r = await fetch(`${env("RUNNER_URL")}/pdf`, { method: "POST", headers: { authorization: `Bearer ${env("RENDER_SECRET")}`, "content-type": "text/html" }, body: html, signal: AbortSignal.timeout(90_000) }).catch(() => null);
  if (!r?.ok) throw new CloudError("server", "The PDF couldn’t be made. Try again in a minute.");
  return new Uint8Array(await r.arrayBuffer());
}
/** Safe in a download header, whatever the host contains. */
export const fileName = (host: string, ext: string) => `${host.replace(/[^\w.-]/g, "_")}-report.${ext}`;
export function reportResponse(body: string | Uint8Array<ArrayBuffer>, host: string, format: "pdf" | "html") {
  return new Response(body, { headers: { "content-type": format === "pdf" ? "application/pdf" : "text/html; charset=utf-8", "content-disposition": `attachment; filename="${fileName(host, format)}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
}
