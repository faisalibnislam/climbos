import { NextResponse, type NextRequest } from "next/server";
import { createClient, currentUser } from "@/lib/supabase/server";
import { myWorkspaces } from "@/lib/workspaces";

// /app opens the workspace the person used last (remembered on their profile, so it
// survives signing out and works on any device), else their first one, else setup.
export async function GET(request: NextRequest) {
  const [user, workspaces] = await Promise.all([currentUser(), myWorkspaces()]);
  let target = workspaces[0];
  if (user && workspaces.length > 1) {
    const supabase = await createClient();
    const { data } = await supabase.from("profiles").select("last_workspace_id").eq("id", user.id).maybeSingle();
    target = workspaces.find((w) => w.id === data?.last_workspace_id) ?? target;
  }
  return NextResponse.redirect(new URL(target ? `/app/${target.slug}` : "/onboarding", request.nextUrl.origin));
}
