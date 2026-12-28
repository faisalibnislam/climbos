import { ReviewsOf } from "@/screens/critics";

export const metadata = { title: "Project" };
export default async function Page({ params }: { params: Promise<{ host: string }> }) { const host = decodeURIComponent((await params).host); return <ReviewsOf key={host} host={host} />; }
