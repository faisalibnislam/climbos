import { cleanParts } from "@climbos/engine";
import { statusOf } from "@/server/api";
import { CloudError } from "@/server/cloud";
import { exportAccess, exportHtml, exportPair, exportSlides, exportStudy, pdfOf, reportResponse } from "@/server/report";
import { token } from "@/server/session";
import { lost } from "@/server/lost";

export const maxDuration = 120;
const FORMATS = ["pdf", "html", "slides", "slides-pdf"] as const;
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params, q = new URL(request.url).searchParams, t = await token(), team = q.get("team"), asked = q.get("format");
  const format = FORMATS.find((f) => f === asked) ?? "html", slides = format === "slides" || format === "slides-pdf", pdf = format === "pdf" || format === "slides-pdf";
  if (!t || !team) return new Response(null, { status: 401 });
  const zone = q.get("zone") ?? "UTC", parts = cleanParts(q.get("parts")?.split(","));
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); } catch { return new Response("zone: use a time zone such as Europe/Paris.", { status: 400 }); }
  try {
    const who = { token: t, team: team as never };
    if (asked === "access") { const f = await exportAccess(who, id, q.has("study")); return reportResponse(f.html, f.host, "html", "accessibility"); }
    const { html, host } = q.has("study") ? await exportStudy(who, id, zone) : q.has("pair") ? await exportPair(who, id)
      : slides ? await exportSlides(who, id, { timeZone: zone, parts }) : await exportHtml(who, id, { pdf, timeZone: zone, language: q.get("language") ?? undefined, parts });
    // The Mac app prints this page itself.
    if (pdf && q.has("print")) return reportResponse(html, host, "html", slides ? "slides" : "report");
    return reportResponse(pdf ? await pdfOf(html) : html, host, pdf ? "pdf" : "html", slides ? "slides" : "report");
  } catch (e) {
    if (e instanceof CloudError) return new Response(e.message, { status: statusOf(e), headers: { "cache-control": "no-store" } });
    lost("export", e);
    return new Response("The report couldn’t be made. Try again in a minute.", { status: 502, headers: { "cache-control": "no-store" } });
  }
}
