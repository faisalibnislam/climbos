import { redirect } from "next/navigation";
import { cloud, CloudError } from "@/server/cloud";
import { token } from "@/server/session";
import { Shell } from "@/screens/shell";

export default async function Layout({ children }: { children: React.ReactNode }) {
  const t = await token();
  if (!t) redirect("/sign-in");
  const me = await cloud("auth.me", { token: t }).catch((e: unknown) => { if (e instanceof CloudError && e.code === "signed_out") return null; throw e; });
  if (me?.stage !== "full") redirect("/sign-in");
  return <Shell first={me}>{children}</Shell>;
}
