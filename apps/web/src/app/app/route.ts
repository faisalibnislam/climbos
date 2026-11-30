import { NextResponse, type NextRequest } from "next/server";
import { createClient, currentUser } from "@/lib/supabase/server";
import { myWorkspaces } from "@/lib/workspaces";

/** The workspace the person used last (remembered on their profile), or null. */
async function lastWorkspaceId(): Promise<string | null> {
  const user = await currentUser();
  if (!user) return null;
  const supabase = await createClient();
  const { data } = await supabase.from("profiles").select("last_workspace_id").eq("id", user.id).maybeSingle();
  return (data?.last_workspace_id as string | null | undefined) ?? null;
}

// /app opens the workspace the person used last (remembered on their profile, so it
// survives signing out and works on any device), else their first one, else setup.
// The workspaces and the profile are read side by side: one round trip, not two.
export async function GET(request: NextRequest) {
  const [workspaces, lastId] = await Promise.all([myWorkspaces(), lastWorkspaceId()]);
  const target = workspaces.find((w) => w.id === lastId) ?? workspaces[0];
  return NextResponse.redirect(new URL(target ? `/app/${target.slug}` : "/onboarding", request.nextUrl.origin));
}
