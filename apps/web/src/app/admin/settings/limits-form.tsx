"use client";

import { Card, Field, inputClass } from "@/components/ui";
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
    <div id="sending-limits" className="scroll-mt-6">
    <Card className="p-4">
      <p className="mb-1 text-[13px] font-medium">Sending limits</p>
      <p className="mb-3 text-xs text-fg-3">The one place to change them. A workspace can choose less where its own settings allow, never more.</p>
      <ActionForm action={saveAllSendingLimits} submit="Save limits" pending="Saving…">
        <Field label="Journey emails a day" hint="Per workspace, on the shared climbOS domain. 1 to 10,000.">
          <input name="journey_daily_cap" inputMode="numeric" defaultValue={limits.journeyDailyCap} className={inputClass} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Outreach, starting limit" hint="New people a day for a new workspace.">
            <input name="outreach_daily_default" inputMode="numeric" defaultValue={limits.outreachDailyDefault} className={inputClass} />
          </Field>
          <Field label="Outreach, maximum" hint="The most a workspace may choose, up to 100.">
            <input name="outreach_daily_max" inputMode="numeric" defaultValue={limits.outreachDailyMax} className={inputClass} />
          </Field>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium">Default quiet hours</span>
          <div className="flex items-center gap-2">
            <input name="quiet_start" type="number" min={0} max={23} defaultValue={limits.quiet.start} aria-label="Quiet hours start" className={`${inputClass} w-20`} />
            <span className="text-[13px] text-fg-2">to</span>
            <input name="quiet_end" type="number" min={0} max={23} defaultValue={limits.quiet.end} aria-label="Quiet hours end" className={`${inputClass} w-20`} />
          </div>
          <span className="text-xs text-fg-3">Whole hours, in each business&apos;s own time zone.</span>
        </div>
      </ActionForm>
    </Card>
    </div>
  );
}
