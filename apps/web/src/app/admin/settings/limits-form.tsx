"use client";

import { Field } from "@/components/ui";
import { NumberInput } from "@/components/ui/number-input";
import { saveAllSendingLimits } from "@/app/admin-actions";
import { ActionForm } from "../action-form";

export type SendingLimits = {
  journeyDailyCap: number;
  outreachDailyDefault: number;
  outreachDailyMax: number;
  quiet: { start: number; end: number };
};

/** Every daily sending limit in one place. Customers can't change these. */
export function SendingLimitsForm({ limits }: { limits: SendingLimits }) {
  return (
    <section id="sending-limits" className="flex scroll-mt-6 flex-col gap-3 rounded-card border border-line bg-surface p-4">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-section-title">Sending limits</h2>
        <p className="text-meta text-fg-2">A workspace can choose less where its settings allow, never more.</p>
      </div>
      <ActionForm action={saveAllSendingLimits} submit="Save limits" pending="Saving…" variant="secondary">
        <Field label="Journey emails a day" hint="Per workspace, on the shared climbOS domain. 1 to 10,000.">
          <NumberInput name="journey_daily_cap" min={1} max={10_000} defaultValue={limits.journeyDailyCap} required />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Outreach to start" hint="New people a day.">
            <NumberInput name="outreach_daily_default" min={1} max={100} defaultValue={limits.outreachDailyDefault} required />
          </Field>
          <Field label="Outreach maximum" hint="Up to 100.">
            <NumberInput name="outreach_daily_max" min={1} max={100} defaultValue={limits.outreachDailyMax} required />
          </Field>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-ui font-medium">Default quiet hours</span>
          <div className="flex items-center gap-2">
            <NumberInput name="quiet_start" min={0} max={23} defaultValue={limits.quiet.start} aria-label="Quiet hours start" className="w-20" />
            <span className="text-ui text-fg-2">to</span>
            <NumberInput name="quiet_end" min={0} max={23} defaultValue={limits.quiet.end} aria-label="Quiet hours end" className="w-20" />
          </div>
          <span className="text-meta text-fg-2">Whole hours, in each business&apos;s own time zone.</span>
        </div>
      </ActionForm>
    </section>
  );
}
