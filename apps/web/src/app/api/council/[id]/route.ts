import { statusOf } from "@/server/api";
import { CloudError } from "@/server/cloud";
import { exportCouncil } from "@/server/council";
import { lost } from "@/server/lost";
import { pdfOf, reportResponse } from "@/server/report";
import { token } from "@/server/session";

export const maxDuration = 120;
/** A finished review by the Design council as a PDF or as one page. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params, q = new URL(request.url).searchParams, t = await token(), team = q.get("team"), pdf = q.get("format") === "pdf", zone = q.get("zone") ?? "UTC";
  if (!t || !team) return new Response(null, { status: 401 });
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); } catch { return new Response("zone: use a time zone such as Europe/Paris.", { status: 400 }); }
  try {
    const { html, title } = await exportCouncil({ token: t, team: team as never, uuid: id }, { pdf, timeZone: zone });
    // The Mac app prints this page itself.
    return pdf && !q.has("print") ? reportResponse(await pdfOf(html), title, "pdf", "review") : reportResponse(html, title, "html", "review");
  } catch (e) {
    if (e instanceof CloudError) return new Response(e.message, { status: statusOf(e), headers: { "cache-control": "no-store" } });
    lost("council export", e);
    return new Response("The review couldn’t be made into a file. Try again in a minute.", { status: 502, headers: { "cache-control": "no-store" } });
  }
}
