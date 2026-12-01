// CSV export of companies or people (the file itself is built in csv.ts,
// shared with the desktop app).

import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { buildLeadsCsv } from "./csv";

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) return new Response("Not found", { status: 404 });
  const kind = new URL(request.url).searchParams.get("kind") === "people" ? "people" : "companies";
  const csv = await buildLeadsCsv(await createClient(), ws, kind);
  const date = new Date().toISOString().slice(0, 10);
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${slug}-${kind}-${date}.csv"`,
      "cache-control": "no-store",
    },
  });
}
