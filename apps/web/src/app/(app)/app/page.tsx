import { redirect } from "next/navigation";
import { Home } from "@/screens/home";

export const metadata = { title: "Home" };
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // The test form lived here before. Old links still carry its choices.
  const q = Object.entries(await searchParams).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : []));
  if (q.length) redirect(`/app/tests/new?${new URLSearchParams(q)}`);
  return <Home />;
}
