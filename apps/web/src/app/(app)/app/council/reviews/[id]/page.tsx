import { CouncilPage } from "@/screens/council-review";

export const metadata = { title: "Review" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <CouncilPage key={id} id={id} />; }
