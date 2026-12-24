import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cloud, CloudError } from "@/server/cloud";
import { token } from "@/server/session";
import { early } from "@/server/early";
import { Shell } from "@/screens/shell";

export default async function Layout({ children }: { children: React.ReactNode }) {
  const t = await token();
  // A link in an email opens what it names, after signing in.
  const path = (await headers()).get("x-path") ?? "/app", enter = `/sign-in?next=${encodeURIComponent(path)}`;
  if (!t) redirect(enter);
  const me = await cloud("auth.me", { token: t }).catch((e: unknown) => { if (e instanceof CloudError && e.code === "signed_out") return null; throw e; });
  if (me?.stage !== "full") redirect(enter);
  return <Shell first={me} early={early(t, me, path)}>{children}</Shell>;
}
