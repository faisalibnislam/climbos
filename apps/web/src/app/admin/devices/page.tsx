import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageBody, PageHeader } from "@/components/ui";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { DevicesPanel } from "./devices-panel";

export const metadata: Metadata = { title: "Devices" };

/** The team's Macs (Mac app only): who's online, which Mac sends, and pairing a new one. */
export default function DevicesPage() {
  if (!CLIMBOS_LOCAL) notFound();
  return (
    <>
      <PageHeader title="Devices" description="The Macs in your team. Work syncs between them over your network." />
      <PageBody>
        <DevicesPanel />
      </PageBody>
    </>
  );
}
