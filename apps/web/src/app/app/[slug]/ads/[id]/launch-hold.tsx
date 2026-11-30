"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/actions";
import { clearLaunchHold } from "@/app/hold-actions";
import { Button, Card, useConfirmSubmit, type ConfirmOptions } from "@/components/ui";

const START_FRESH: ConfirmOptions = {
  title: "Start fresh?",
  body: "climbOS will forget the paused campaign on the ad platform and make a new one next time. You can delete the old one there.",
  confirmLabel: "Start fresh",
};

export function LaunchHoldCard({ slug, id, isOwner, canStartFresh }: { slug: string; id: string; isOwner: boolean; canStartFresh: boolean }) {
  const [state, clear, clearing] = useActionState<FormState, FormData>(clearLaunchHold, undefined);
  const confirmStartFresh = useConfirmSubmit(START_FRESH);
  return (
    <Card className="flex flex-col gap-3 p-5 text-[13px]">
      <div className="flex flex-col gap-1">
        <h2 className="text-[15px]">The launch stopped partway</h2>
        <p className="text-fg-2">
          climbOS paused this campaign on the ad platform so nothing gets spent. Open your ad account and check what&apos;s there before you carry on.
        </p>
      </div>
      {isOwner ? (
        <div className="flex flex-wrap items-center gap-2">
          <form action={clear}>
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="id" value={id} />
            <Button type="submit" disabled={clearing}>{clearing ? "Working…" : "Try the launch again"}</Button>
          </form>
          {canStartFresh ? (
            <form action={clear} onSubmit={confirmStartFresh}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="forget" value="yes" />
              <Button type="submit" variant="secondary" disabled={clearing}>Start fresh</Button>
            </form>
          ) : null}
          {state?.ok ? <span className="text-xs text-sage">{state.ok}</span> : null}
          {state?.error ? <span className="text-xs text-red">{state.error}</span> : null}
        </div>
      ) : (
        <p className="text-fg-3">Ask the workspace owner to check the ad account and restart the launch.</p>
      )}
    </Card>
  );
}
