// CSV export of companies or people, following the page's filters or the ticked
// rows (the file itself is built in csv.ts, shared with the desktop app).

import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { buildLeadsCsv, scopeFrom } from "./csv";

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) return new Response("Not found", { status: 404 });
  const sp = new URL(request.url).searchParams;
  const kind = sp.get("kind") === "people" ? "people" : "companies";
  // The page's filters, list or search, or the ticked rows (csv.ts scopeFrom).
  const csv = await buildLeadsCsv(await createClient(), ws, kind, scopeFrom(sp));
  const date = new Date().toISOString().slice(0, 10);
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${slug}-${kind}-${date}.csv"`,
      "cache-control": "no-store",
    },
  });
}
