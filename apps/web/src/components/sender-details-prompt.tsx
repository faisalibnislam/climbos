import { timeZoneOptions } from "@/lib/business-profile";
import { senderDefaults } from "@/lib/sender-defaults";
import { SenderDetailsForm } from "./sender-details-form";

/**
 * Asks for the sender name, postal address and time zone right before the
 * first email goes out, instead of during onboarding. Shows nothing once the
 * business profile has a postal address and time zone. The read is shared
 * with the page around it (senderDefaults is cached per request).
 */
export async function SenderDetailsPrompt({ slug, workspaceId, businessName, canEdit }: { slug: string; workspaceId: string; businessName: string; canEdit: boolean }) {
  const sender = await senderDefaults(workspaceId);
  if (sender.postal_address && sender.time_zone) return null;
  return (
    <section aria-labelledby="sender-details-title" className="flex flex-col gap-1 rounded-card border border-line bg-surface p-4">
      <h2 id="sender-details-title" className="text-section-title">Before your first email</h2>
      <p className="text-ui text-fg-2">Every email shows who it&apos;s from and your postal address. Add them once for every journey and outreach email.</p>
      {canEdit ? (
        <SenderDetailsForm
          slug={slug}
          businessName={businessName}
          timeZones={timeZoneOptions()}
          initial={{ sender_name: sender.sender_name ?? "", postal_address: sender.postal_address ?? "", time_zone: sender.time_zone ?? "" }}
        />
      ) : (
        <p className="text-meta text-fg-2">Ask someone on the team to add them in the business profile.</p>
      )}
    </section>
  );
}
