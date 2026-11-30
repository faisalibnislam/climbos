import { redirect } from "next/navigation";

export default async function OutreachHome({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  redirect(`/app/${slug}/outreach/campaigns`);
}
