import { Suspense } from "react";
import { SegmentPage } from "@/screens/campaigns/segment";

export const metadata = { title: "Segment" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <Suspense><SegmentPage id={id} /></Suspense>; }
