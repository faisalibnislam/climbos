import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageBody, PageHeader } from "@/components/ui";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { DevicesPanel } from "./devices-panel";

export const metadata: Metadata = { title: "Devices" };

/** The team's Macs (Mac app only): who's online, which Mac sends, and cloud sending. Teammates join through Settings › Team. */
export default function DevicesPage() {
  if (!CLIMBOS_LOCAL) notFound();
  return (
    <>
      <PageHeader title="Devices" description="Your team's Macs. Work syncs over your network, and through the climbOS cloud when Macs are apart." />
      <PageBody>
        <DevicesPanel />
      </PageBody>
    </>
  );
}
