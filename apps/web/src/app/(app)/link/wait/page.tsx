import { Finishing } from "@/screens/finishing";

export const metadata = { title: "Connecting an account" };
/** What the person sees while the cloud asks the provider. The one-time code is in a cookie by now, never in this address. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const p = await searchParams;
  return <Finishing from={typeof p.with === "string" ? p.with : ""} id={typeof p.id === "string" ? p.id : ""} />;
}
