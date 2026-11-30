"use client";

import { useState } from "react";
import type { FormState } from "@/app/actions";
import { clearLaunchHold } from "@/app/hold-actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Card, type ConfirmOptions } from "@/components/ui";

const START_FRESH: ConfirmOptions = {
  title: "Start fresh?",
  body: "climbOS will forget the paused campaign on the ad platform and make a new one next time. You can delete the old one there.",
  confirmLabel: "Start fresh",
};

export function LaunchHoldCard({ slug, id, isOwner, canStartFresh }: { slug: string; id: string; isOwner: boolean; canStartFresh: boolean }) {
  // Both buttons share one result line: whichever finished last.
  const [state, setState] = useState<FormState>(undefined);
  const retry = useActionForm<FormState>(clearLaunchHold, { onResult: setState });
  const fresh = useActionForm<FormState>(clearLaunchHold, { confirm: START_FRESH, onResult: setState });
  const clearing = retry.pending || fresh.pending;
  return (
    <Card className="flex flex-col gap-3 p-4 text-ui">
      <div className="flex flex-col gap-1">
        <h2 className="text-section-title">The launch stopped partway</h2>
        <p className="text-fg-2">
          climbOS paused this campaign on the ad platform so nothing gets spent. Open your ad account and check what&apos;s there before you carry on.
        </p>
      </div>
      {isOwner ? (
        <div className="flex flex-wrap items-center gap-2">
          <form {...retry.form}>
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="id" value={id} />
            <SubmitButton disabled={clearing}>Try the launch again</SubmitButton>
          </form>
          {canStartFresh ? (
            <form {...fresh.form}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="forget" value="yes" />
              <SubmitButton variant="secondary" disabled={clearing}>Start fresh</SubmitButton>
            </form>
          ) : null}
          <FormMessage state={state} />
        </div>
      ) : (
        <p className="text-fg-2">Ask the workspace owner to check the ad account and start the launch again.</p>
      )}
    </Card>
  );
}
