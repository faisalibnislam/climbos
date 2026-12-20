import { Suspense } from "react";
import { CampaignPage } from "@/screens/campaigns/campaign";

export const metadata = { title: "Campaign" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <Suspense><CampaignPage id={id} /></Suspense>; }
