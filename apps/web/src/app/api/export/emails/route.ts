import { csvHeader, csvRow, VERDICTS, type Verdict } from "@climbos/email";
import { cloud, CloudError } from "@/server/cloud";
import { token } from "@/server/session";

export const maxDuration = 120;
/** A list, or everything the team has checked, as CSV. Sent a page at a time. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams, t = await token(), team = q.get("team"), verdict = VERDICTS.find((v) => v === q.get("verdict"));
  if (!t || !team) return new Response(null, { status: 401 });
  const page = (cursor: string | null) => cloud("emails.rows", { token: t, team: team as never, uuid: q.get("list"), verdict: verdict as Verdict | undefined, text: q.get("text") ?? undefined, cursor, count: 1000 });
  try {
    let next = await page(null), first = true;
    const write = new TextEncoder(), body = new ReadableStream({
      async pull(out) {
        // The mark in front tells Excel that the file is UTF-8.
        out.enqueue(write.encode((first ? `\uFEFF${csvHeader}` : "") + next.rows.map(csvRow).join("")));
        first = false;
        if (next.cursor) next = await page(next.cursor); else out.close();
      },
    });
    return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store" } });
  } catch (e) {
    if (!(e instanceof CloudError)) console.error("export", e instanceof Error ? e.message : e);
    return new Response(null, { status: e instanceof CloudError && e.code === "not_found" ? 404 : 502 });
  }
}
