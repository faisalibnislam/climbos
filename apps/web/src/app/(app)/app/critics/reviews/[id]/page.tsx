import { ReviewPage } from "@/screens/critics-review";

export const metadata = { title: "Review" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <ReviewPage key={id} id={id} />; }
