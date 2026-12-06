import { Banner, Pill } from "@/components/ui";
import { envIsSet } from "@/lib/deployment-env";

// One message about whether journey emails go out, shown once per journeys screen. In the Mac app the names come from
// the engine (/__climbos/connections/available), matching when its journey task sends (tasks/journeys.rs sender()).
export const journeySendingOn = () => envIsSet("RESEND_API_KEY") && envIsSet("JOURNEYS_FROM_EMAIL");

export const SENDING_RULE = "Nothing is sent until a journey is approved and turned on.";

/** The "sending is off" note, inside the content column (DESIGN.md Banners). Nothing when sending is on. */
export function SendingStatus({ on }: { on: boolean }) {
  if (on) return null;
  return (
    <Banner tone="neutral" icon={<Pill>Not sending</Pill>}>
      Journey emails need a sending service set up by an admin. Build and approve journeys now; nothing goes out until then.
    </Banner>
  );
}
