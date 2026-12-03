import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageBody, PageHeader, Section } from "@/components/ui";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { AssistantSettingsPanel } from "./assistant-settings";

export const metadata: Metadata = { title: "Assistant" };

/**
 * Admin › Assistant (Mac app only): the assistant's main and backup cloud models, its optional assistant-only keys
 * and a test. Owners and Admins only (Admin's gate, and the engine checks again); Members don't see it.
 */
export default function AssistantPage() {
  if (!CLIMBOS_LOCAL) notFound();
  return (
    <>
      <PageHeader title="Assistant" description="The cloud model that answers the assistant, its backup and its keys." />
      <PageBody>
        <Section card flush>
          <AssistantSettingsPanel />
        </Section>
      </PageBody>
    </>
  );
}
