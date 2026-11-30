import { redirect } from "next/navigation";

// Leads › Outreach moved to Outreach › Campaigns (its own sidebar item).
export default async function OldOutreach({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ mailbox?: string }> }) {
  const { slug } = await params;
  const { mailbox } = await searchParams;
  redirect(mailbox ? `/app/${slug}/outreach/mailboxes?mailbox=${encodeURIComponent(mailbox)}` : `/app/${slug}/outreach/campaigns`);
}
