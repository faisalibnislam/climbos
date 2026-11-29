import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Workspace search for the command palette. search_workspace() checks that the
// signed-in user is a member and returns nothing otherwise.
export async function GET(request: NextRequest) {
  const ws = request.nextUrl.searchParams.get("ws") ?? "";
  const q = (request.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 100);
  if (!UUID.test(ws) || q.length < 1) return NextResponse.json({ results: [] });
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("search_workspace", { ws, q, per_kind: 5 });
  if (error) return NextResponse.json({ results: [], error: "Search failed." }, { status: 500 });
  return NextResponse.json({ results: data ?? [] }, { headers: { "cache-control": "private, no-store" } });
}
