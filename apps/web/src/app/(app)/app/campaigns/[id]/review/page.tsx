import { Review } from "@/screens/campaigns/review";

export const metadata = { title: "Review and send" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <Review id={id} />; }
