"use client";

import { Card, Field, inputClass } from "@/components/ui";
import { saveSendingLimits } from "@/app/admin-setup-actions";
import { SetupForm } from "../setup-form";

/** The sending limits every workspace works within. Customers can't change them. */
export function SendingLimitsForm({ journeyDailyCap, outreachDailyMax, quiet }: { journeyDailyCap: number; outreachDailyMax: number; quiet: { start: number; end: number } }) {
  return (
    <Card className="p-4">
      <p className="mb-1 text-[13px] font-medium">Sending limits</p>
      <p className="mb-3 text-xs text-fg-3">Defaults for every workspace. A workspace can choose less where its own settings allow, never more.</p>
      <SetupForm action={saveSendingLimits} submit="Save limits" pending="Saving…">
        <Field label="Journey emails a day" hint="Per workspace, on the shared climbOS domain.">
          <input name="journey_daily_cap" inputMode="numeric" defaultValue={journeyDailyCap} className={inputClass} />
        </Field>
        <Field label="Outreach, new people a day" hint="The most a workspace may set, 1 to 100.">
          <input name="outreach_daily_max" inputMode="numeric" defaultValue={outreachDailyMax} className={inputClass} />
        </Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium">Default quiet hours</span>
          <div className="flex items-center gap-2">
            <input name="quiet_start" type="number" min={0} max={23} defaultValue={quiet.start} aria-label="Quiet hours start" className={`${inputClass} w-20`} />
            <span className="text-[13px] text-fg-2">to</span>
            <input name="quiet_end" type="number" min={0} max={23} defaultValue={quiet.end} aria-label="Quiet hours end" className={`${inputClass} w-20`} />
          </div>
          <span className="text-xs text-fg-3">Whole hours, in each business&apos;s own time zone.</span>
        </div>
      </SetupForm>
    </Card>
  );
}
