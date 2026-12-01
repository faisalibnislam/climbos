// /app in the desktop app: the workspace the person used last, else their first, else setup
// (what ./route.ts does for the Next.js build).
import { redirect } from "next/navigation";
import { createClient, currentUser } from "@/lib/supabase/server";
import { myWorkspaces } from "@/lib/workspaces";

export default async function OpenLastWorkspace(): Promise<null> {
  const user = await currentUser();
  const [workspaces, profile] = await Promise.all([
    myWorkspaces(),
    user ? (await createClient()).from("profiles").select("last_workspace_id").eq("id", user.id).maybeSingle() : null,
  ]);
  const lastId = (profile?.data?.last_workspace_id as string | null | undefined) ?? null;
  const target = workspaces.find((w) => w.id === lastId) ?? workspaces[0];
  redirect(target ? `/app/${target.slug}` : "/onboarding");
}
