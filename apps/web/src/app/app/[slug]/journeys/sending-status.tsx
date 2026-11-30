import { Banner, Pill } from "@/components/ui";

// One message about whether journey emails go out, shown once per journeys screen.
export const journeySendingOn = () => Boolean(process.env.RESEND_API_KEY && process.env.JOURNEYS_FROM_EMAIL);

export const SENDING_RULE = "Nothing is sent until a journey is approved and turned on.";

/** The "coming soon" note, inside the content column (DESIGN.md Banners). Nothing when sending is on. */
export function SendingStatus({ on }: { on: boolean }) {
  if (on) return null;
  return (
    <Banner tone="neutral" icon={<Pill>Coming soon</Pill>}>
      Email sending opens soon. Build and approve journeys now; nothing goes out until then.
    </Banner>
  );
}
