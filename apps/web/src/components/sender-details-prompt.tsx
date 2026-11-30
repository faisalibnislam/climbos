import { senderDefaults, timeZoneOptions } from "@/lib/business-profile";
import { createClient } from "@/lib/supabase/server";
import { SenderDetailsForm } from "./sender-details-form";

/**
 * Asks for the sender name, postal address and time zone right before the
 * first email goes out, instead of during onboarding. Shows nothing once the
 * business profile has a postal address and time zone.
 */
export async function SenderDetailsPrompt({ slug, workspaceId, businessName, canEdit }: { slug: string; workspaceId: string; businessName: string; canEdit: boolean }) {
  const supabase = await createClient();
  const sender = await senderDefaults(supabase, workspaceId);
  if (sender.postal_address && sender.time_zone) return null;
  return (
    <section aria-labelledby="sender-details-title" className="rounded-lg border border-line bg-surface p-4">
      <h2 id="sender-details-title" className="text-[14px]">Before your first email</h2>
      <p className="mt-0.5 text-[13px] text-fg-2">
        Every marketing email shows who it&apos;s from and a postal address. Add them once here and every journey and outreach email uses them.
      </p>
      {canEdit ? (
        <SenderDetailsForm
          slug={slug}
          businessName={businessName}
          timeZones={timeZoneOptions()}
          initial={{ sender_name: sender.sender_name ?? "", postal_address: sender.postal_address ?? "", time_zone: sender.time_zone ?? "" }}
        />
      ) : (
        <p className="mt-2 text-xs text-fg-2">Ask an owner or editor to add them in the business profile.</p>
      )}
    </section>
  );
}
