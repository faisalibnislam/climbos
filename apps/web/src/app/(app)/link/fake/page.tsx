import { notFound } from "next/navigation";
import { NAME, type Provider } from "@/lib/connect";
import { PretendAccount } from "@/screens/pretend-account";
import { cloud } from "@/server/cloud";
import { token } from "@/server/session";

export const metadata = { title: "Pretend account" };
/** Stands in for Google's and Meta's own page where someone says yes or no. It is there only while the cloud answers for pretend accounts, which it never does on the live site. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const p = await searchParams, t = await token(), me = t ? await cloud("auth.me", { token: t }).catch(() => null) : null;
  const team = me?.stage === "full" ? me.team : null, on = t && team ? await cloud("connections.on", { token: t, team }).catch(() => null) : null;
  if (!on?.fake || typeof p.state !== "string" || typeof p.for !== "string" || !Object.hasOwn(NAME, p.for)) notFound();
  return <PretendAccount provider={p.for as Provider} state={p.state} />;
}
