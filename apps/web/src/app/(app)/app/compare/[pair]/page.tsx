import { Pair } from "@/screens/pair";

export const metadata = { title: "Comparison" };
export default async function Page({ params }: { params: Promise<{ pair: string }> }) { const { pair } = await params; return <Pair key={pair} id={pair} />; }
