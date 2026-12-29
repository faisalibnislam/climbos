import { SearchCheckPage } from "@/screens/search-check";

export const metadata = { title: "Result" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <SearchCheckPage key={id} id={id} />; }
