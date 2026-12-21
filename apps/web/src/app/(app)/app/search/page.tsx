import { SearchPage } from "@/screens/search";

export const metadata = { title: "Search" };
export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) { const q = (await searchParams).q; return <SearchPage q={(Array.isArray(q) ? q[0] : q ?? "").trim().slice(0, 300)} />; }
