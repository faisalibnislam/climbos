import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageBody, PageHeader, Section } from "@/components/ui";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { LocalModelsPanel } from "../settings/local-models";

export const metadata: Metadata = { title: "Local AI models" };

/**
 * Admin › Local AI models (Mac app only): the model manager (each model on this Mac, its version, status and what it
 * runs, updates checked and gated on this Mac, rollback, per-feature overrides, every team Mac), the local-model step
 * switches and the AI router's settings. Members see it; Owners and Admins change it.
 */
export default function LocalModelsPage() {
  if (!CLIMBOS_LOCAL) notFound();
  return (
    <>
      <PageHeader title="Local AI models" description="The models on this Mac, kept current and checked before they're used." />
      <PageBody>
        <Section card flush>
          <LocalModelsPanel />
        </Section>
      </PageBody>
    </>
  );
}
