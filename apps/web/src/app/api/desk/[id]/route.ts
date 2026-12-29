import { statusOf } from "@/server/api";
import { CloudError } from "@/server/cloud";
import { lost } from "@/server/lost";
import { pdfOf, reportResponse } from "@/server/report";
import { token } from "@/server/session";
import { exportWork } from "@/server/works";

export const maxDuration = 120;
/** What a desk tool made, as a PDF or as one page. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params, q = new URL(request.url).searchParams, t = await token(), team = q.get("team"), pdf = q.get("format") === "pdf", zone = q.get("zone") ?? "UTC";
  if (!t || !team) return new Response(null, { status: 401 });
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); } catch { return new Response("zone: use a time zone such as Europe/Paris.", { status: 400 }); }
  try {
    const { html, title, what } = await exportWork({ token: t, team: team as never }, id, { pdf, timeZone: zone });
    // The Mac app prints this page itself.
    return pdf && !q.has("print") ? reportResponse(await pdfOf(html), title, "pdf", what) : reportResponse(html, title, "html", what);
  } catch (e) {
    if (e instanceof CloudError) return new Response(e.message, { status: statusOf(e), headers: { "cache-control": "no-store" } });
    lost("desk export", e);
    return new Response("This couldn’t be made into a file. Try again in a minute.", { status: 502, headers: { "cache-control": "no-store" } });
  }
}
