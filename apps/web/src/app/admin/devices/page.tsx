import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageBody, PageHeader } from "@/components/ui";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { ComputePanel } from "./compute-panel";
import { DevicesPanel } from "./devices-panel";

export const metadata: Metadata = { title: "Devices" };

/** The team's Macs (Mac app only): who's online, which Mac sends, cloud sending, and background work (local compute). Teammates join through Settings › Team. */
export default function DevicesPage() {
  if (!CLIMBOS_LOCAL) notFound();
  return (
    <>
      <PageHeader title="Devices" description="Your team's Macs. Work syncs over your network, and through the climbOS cloud when Macs are apart." />
      <PageBody>
        <DevicesPanel />
        <div className="mt-8">
          <ComputePanel />
        </div>
      </PageBody>
    </>
  );
}
