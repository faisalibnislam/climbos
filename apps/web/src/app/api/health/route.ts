import { NextResponse, connection } from "next/server";
import { supabaseUrl } from "@/lib/supabase/env";

// GET /api/health for Uptime Kuma and Vercel checks: 200 when the app runs
// and Supabase answers, 503 otherwise. It returns no versions, keys or error
// text. The database check is one indexed `limit 1` read through PostgREST
// with the server-only key (or, without it, Supabase Auth's own health
// endpoint), and each server instance reuses a result for 15 seconds so the
// endpoint can't be used to load the database.

const CACHE_MS = 15_000;
const TIMEOUT_MS = 3_000;

let last: { at: number; ok: boolean } | null = null;

async function databaseAnswers(): Promise<boolean> {
  const url = supabaseUrl();
  const secret = process.env.SUPABASE_SECRET_KEY;
  const publishable = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !(secret || publishable)) return false;
  const target = secret ? `${url}/rest/v1/workspaces?select=id&limit=1` : `${url}/auth/v1/health`;
  const key = (secret ?? publishable)!;
  try {
    const res = await fetch(target, {
      // Supabase's API keys (sb_secret_/sb_publishable_) go in the apikey header only.
      headers: { apikey: key },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

export async function GET() {
  await connection();
  const now = Date.now();
  if (!last || now - last.at > CACHE_MS) last = { at: now, ok: await databaseAnswers() };
  const body = { ok: last.ok, database: last.ok ? "ok" : "down" };
  return NextResponse.json(body, { status: last.ok ? 200 : 503, headers: { "cache-control": "no-store" } });
}

export function HEAD() {
  return GET().then((r) => new NextResponse(null, { status: r.status, headers: r.headers }));
}
