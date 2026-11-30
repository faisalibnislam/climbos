"use client";

import { Pill } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { IconCheck } from "@/components/icons";
import { StatusError, StatusForm, useStatus } from "./status-scope";

/** "On the list", "Done" or "Not now", following the optimistic status. */
export function PlanStatusTag() {
  const { status } = useStatus();
  if (status === "accepted") return <Pill tone="good">On the list</Pill>;
  if (status === "done") return <Pill tone="good">Done</Pill>;
  if (status === "dismissed") return <Pill>Not now</Pill>;
  return null;
}

/** Add to my list, then Mark done; Not now, then Restore. One primary at most. */
export function PlanStatusActions() {
  const { status } = useStatus();
  return (
    <div className="flex flex-col gap-1.5">
      <StatusForm className="flex flex-wrap gap-2">
        {status === "done" ? (
          <SubmitButton size="sm" variant="secondary" name="status" value="accepted">
            Not done yet
          </SubmitButton>
        ) : status === "accepted" ? (
          <SubmitButton size="sm" name="status" value="done" icon={<IconCheck />}>
            Mark done
          </SubmitButton>
        ) : status !== "dismissed" ? (
          <SubmitButton size="sm" name="status" value="accepted" icon={<IconCheck />}>
            Add to my list
          </SubmitButton>
        ) : null}
        {status === "dismissed" ? (
          <SubmitButton size="sm" variant="secondary" name="status" value="suggested">
            Restore
          </SubmitButton>
        ) : status !== "done" ? (
          <SubmitButton size="sm" variant="ghost" name="status" value="dismissed">
            Not now
          </SubmitButton>
        ) : null}
      </StatusForm>
      <StatusError />
    </div>
  );
}
