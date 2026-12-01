// CSV export of opportunities, with the list's filters (the file is built in
// csv.ts, shared with the desktop app).

import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { buildOpportunitiesCsv } from "./csv";

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) return new Response("Not found", { status: 404 });
  const url = new URL(request.url);
  const csv = await buildOpportunitiesCsv(await createClient(), { id: ws.id, slug }, url.searchParams, url.origin);
  const date = new Date().toISOString().slice(0, 10);
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${slug}-opportunities-${date}.csv"`,
      "cache-control": "no-store",
    },
  });
}
