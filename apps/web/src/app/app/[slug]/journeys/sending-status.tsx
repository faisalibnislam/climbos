// One message about whether journey emails go out, used on every journeys screen.
export const journeySendingOn = () => Boolean(process.env.RESEND_API_KEY && process.env.JOURNEYS_FROM_EMAIL);

export const SENDING_RULE = "Nothing is sent until a journey is approved and turned on.";

export function SendingStatus({ on }: { on: boolean }) {
  if (on) return null;
  return (
    <p className="rounded-md bg-amber-soft px-3 py-2 text-[13px] text-amber">
      Email sending is coming soon. Build journeys and get them approved now; no emails go out until sending opens for your workspace.
    </p>
  );
}
