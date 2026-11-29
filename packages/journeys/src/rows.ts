// Maps journey rows from the database to the runner's types.
import type { Journey, Step } from "@climbos/messaging";

export type JourneyRow = {
  id: string;
  workspace_id: string;
  name: string;
  kind: Journey["kind"];
  channel: "email" | "sms" | "whatsapp";
  status: "draft" | "active" | "paused";
  quiet_start: number | null;
  quiet_end: number | null;
  timezone: string;
  from_name: string | null;
  reply_to: string | null;
  postal_address: string | null;
  link_url: string | null;
  activation_approval_id: string | null;
  paused_reason: string | null;
};

export type StepRow = {
  id: string;
  position: number;
  wait_hours: number;
  subject: string | null;
  body: string;
  condition: "always" | "not_purchased" | "not_opened";
};

export function journeyFromRows(j: JourneyRow, steps: StepRow[], business: string) {
  const ordered = [...steps].sort((a, b) => a.position - b.position);
  return {
    id: j.id,
    kind: j.kind,
    name: j.name,
    steps: ordered.map(
      (s): Step => ({
        id: s.id,
        waitHours: s.wait_hours,
        channel: j.channel,
        subject: s.subject ?? undefined,
        body: s.body,
        condition: s.condition,
      }),
    ),
    quietHours: j.quiet_start !== null && j.quiet_end !== null ? { start: j.quiet_start, end: j.quiet_end, tz: j.timezone } : undefined,
    workspaceId: j.workspace_id,
    status: j.status,
    channel: j.channel,
    business: j.from_name?.trim() || business,
    fromName: j.from_name,
    replyTo: j.reply_to,
    postalAddress: j.postal_address,
    linkUrl: j.link_url,
  };
}
