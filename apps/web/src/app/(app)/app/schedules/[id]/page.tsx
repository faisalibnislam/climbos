import { WatchPage } from "@/screens/watch";

export const metadata = { title: "Competitor" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <WatchPage key={id} id={id} />; }
