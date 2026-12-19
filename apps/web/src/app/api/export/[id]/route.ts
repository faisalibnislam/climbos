import { CloudError } from "@/server/cloud";
import { exportHtml, pdfOf, reportResponse } from "@/server/report";
import { token } from "@/server/session";

export const maxDuration = 120;
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params, q = new URL(request.url).searchParams, t = await token(), team = q.get("team"), format = q.get("format") === "pdf" ? ("pdf" as const) : ("html" as const);
  if (!t || !team) return new Response(null, { status: 401 });
  const zone = q.get("zone") ?? "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    const { html, host } = await exportHtml({ token: t, team: team as never }, id, { pdf: format === "pdf", timeZone: zone });
    return reportResponse(format === "pdf" ? await pdfOf(html) : html, host, format);
  } catch (e) {
    if (!(e instanceof CloudError)) console.error("export", e instanceof Error ? e.message : e);
    return new Response(null, { status: e instanceof CloudError && e.code === "not_found" ? 404 : 502 });
  }
}
