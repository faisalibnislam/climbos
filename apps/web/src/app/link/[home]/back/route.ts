import type { NextRequest } from "next/server";
import { back, sendOn } from "@/server/connect";
import { token } from "@/server/session";

/** Google and Meta send the person back here after they said yes or no. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ home: string }> }) {
  const { home } = await params;
  if (home !== "google" && home !== "meta") return new Response(null, { status: 404 });
  return sendOn(await back(home, request.nextUrl.searchParams, await token()));
}
