import { redirect } from "next/navigation";

// Leads › Outreach › a batch moved to Outreach › Campaigns.
export default async function OldBatch({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  redirect(`/app/${slug}/outreach/campaigns/${encodeURIComponent(id)}`);
}
