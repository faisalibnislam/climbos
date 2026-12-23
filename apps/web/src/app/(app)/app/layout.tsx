import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cloud, CloudError } from "@/server/cloud";
import { token } from "@/server/session";
import { Shell } from "@/screens/shell";

export default async function Layout({ children }: { children: React.ReactNode }) {
  const t = await token();
  // A link in an email opens what it names, after signing in.
  const enter = `/sign-in?next=${encodeURIComponent((await headers()).get("x-path") ?? "/app")}`;
  if (!t) redirect(enter);
  const me = await cloud("auth.me", { token: t }).catch((e: unknown) => { if (e instanceof CloudError && e.code === "signed_out") return null; throw e; });
  if (me?.stage !== "full") redirect(enter);
  return <Shell first={me}>{children}</Shell>;
}
