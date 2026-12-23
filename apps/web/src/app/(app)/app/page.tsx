import { redirect } from "next/navigation";
import { Projects } from "@/screens/projects";

export const metadata = { title: "Websites" };
/** What New test understood when it lived at this address. Links in emails, kept bookmarks and older Mac apps still use it. */
const STARTS = ["repeat", "versions", "with", "watch", "type", "site"];
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = Object.entries(await searchParams).filter((x): x is [string, string] => STARTS.includes(x[0]) && typeof x[1] === "string");
  if (q.length) redirect(`/app/new?${new URLSearchParams(q)}`);
  return <Projects />;
}
