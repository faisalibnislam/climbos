import { SearchPage } from "@/screens/search";
import { KeptSearch } from "@/screens/search-saved";

export const metadata = { title: "Search" };
const one = (v?: string | string[]) => (Array.isArray(v) ? v[0] : v ?? "").trim();
export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string | string[]; saved?: string | string[] }> }) {
  const p = await searchParams, saved = one(p.saved);
  return saved ? <KeptSearch key={saved} id={saved.slice(0, 64)} /> : <SearchPage q={one(p.q).slice(0, 300)} />;
}
