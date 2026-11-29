import { NextResponse, type NextRequest } from "next/server";
import { myWorkspaces } from "@/lib/workspaces";

// /app sends people to their first workspace, or to set one up.
export async function GET(request: NextRequest) {
  const workspaces = await myWorkspaces();
  const target = workspaces[0] ? `/app/${workspaces[0].slug}` : "/onboarding";
  return NextResponse.redirect(new URL(target, request.nextUrl.origin));
}
