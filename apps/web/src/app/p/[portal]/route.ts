// A client page: a folder's shared reports on one page without scripts. On a team's own address it lives at /p/ too (see proxy.ts).
// With branding on, the page carries the team's name and colour only and never names climbOS.
import { letter } from "@climbos/engine";
import { cloud } from "@/server/cloud";
import { brandOf } from "@/server/report";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const headers = (status = 200) => ({ status, headers: {
  "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
} });
const missing = () => new Response("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Not found</title><body style='font:16px system-ui;display:grid;place-items:center;min-height:90vh;margin:0;color:#333'><p>This page isn’t here. The link may have been turned off.", headers(404));

export async function GET(request: Request, { params }: { params: Promise<{ portal: string }> }) {
  const { portal } = await params, host = request.headers.get("x-report-host"); // set by proxy.ts, which drops any sent from outside
  if (!/^[\w-]{20,64}$/.test(portal)) return missing();
  const found = await cloud("portals.view", { portal, host });
  if (!found) return missing();
  const brand = await brandOf(found.brand), color = /^#[0-9a-f]{6}$/i.test(brand?.color ?? "") ? brand!.color : "#2f6f4f";
  const day = (t: number) => new Date(t).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const items = found.reports.map((r) => `<li><a href="${host ? "" : "/r"}/${esc(r.share)}"><span class="g">${r.score === null ? "–" : letter(r.score)}</span><span class="t"><b>${esc(r.host)}</b>${r.audience ? ` · ${esc(r.audience)}` : ""}${r.quick ? " · Quick check" : ""}<small>${esc(r.headline ?? "")}</small></span><time>${day(r.date)}</time></a></li>`).join("");
  const by = brand ? (brand.website ? `<a href="${esc(brand.website)}" rel="noopener">${esc(brand.company)}</a>` : esc(brand.company)) : "climbOS";
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(found.folder)}</title>
<style>:root{color-scheme:light}body{margin:0;font:15px/1.5 Inter,system-ui,sans-serif;color:#1d1d1f;background:#f7f7f5}main{max-width:760px;margin:0 auto;padding:48px 20px}
header{display:flex;align-items:center;gap:14px;margin-bottom:28px}header img{max-height:40px;max-width:160px}h1{font-size:26px;margin:0}p.s{margin:2px 0 0;color:#666}
ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}a{color:inherit}li a{display:flex;align-items:center;gap:14px;padding:14px 16px;border-radius:12px;background:#fff;border:1px solid #e6e6e2;text-decoration:none}li a:hover{border-color:${color}}
.g{display:grid;place-items:center;width:38px;height:38px;border-radius:10px;background:${color};color:#fff;font-weight:700;flex-shrink:0}.t{flex:1;min-width:0}.t small{display:block;color:#666;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}time{color:#888;font-size:13px;white-space:nowrap}
footer{margin-top:32px;color:#888;font-size:13px}</style>
<main><header>${brand?.logo ? `<img src="${brand.logo}" alt="${esc(brand.company)}">` : ""}<div><h1>${esc(found.folder)}</h1><p class="s">${found.reports.length === 1 ? "1 report" : `${found.reports.length} reports`}</p></div></header>
${items ? `<ul>${items}</ul>` : "<p>No reports are shared here yet.</p>"}
<footer>${brand?.footer ? esc(brand.footer) : `Made by ${by}`}</footer></main></html>`;
  return new Response(html, headers());
}
