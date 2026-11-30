"use client";

import type { ReactNode } from "react";
import { Pill } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { IconCheck } from "@/components/icons";
import { StatusError, StatusForm, useStatus } from "./status-scope";

/*
  Recommendation statuses from Ask climbOS (new, planned, done, dismissed),
  changed optimistically inside a StatusScope with setAdviceStatus.
*/

/** "In your plan", "Done" or "Not for us", following the optimistic status. */
export function AdviceStatusTag({ fallback }: { fallback?: ReactNode }) {
  const { status } = useStatus();
  if (status === "planned") return <Pill tone="good">In your plan</Pill>;
  if (status === "done") return <Pill tone="good">Done</Pill>;
  if (status === "dismissed") return <Pill>Not for us</Pill>;
  return fallback ?? null;
}

/**
 * The buttons for one recommendation. `full` (Ask climbOS) also offers
 * "Add to my plan" and "Undo"; the plan list only offers Done and Not for us.
 */
export function AdviceActions({ full = false }: { full?: boolean }) {
  const { status } = useStatus();
  const open = status === "new" || status === "planned";
  return (
    <>
      <StatusForm className="flex flex-wrap items-center gap-2">
        {full && status === "new" ? (
          <SubmitButton size="sm" variant="secondary" name="status" value="planned">
            Add to my plan
          </SubmitButton>
        ) : null}
        {open && (full || status === "planned") ? (
          <SubmitButton size="sm" variant="secondary" name="status" value="done" icon={<IconCheck />}>
            Done
          </SubmitButton>
        ) : null}
        {(full ? status === "new" : status === "planned") ? (
          <SubmitButton size="sm" variant="ghost" name="status" value="dismissed">
            Not for us
          </SubmitButton>
        ) : null}
        {full && !open ? (
          <SubmitButton size="sm" variant="ghost" name="status" value="new">
            Undo
          </SubmitButton>
        ) : null}
      </StatusForm>
      <StatusError className="basis-full" />
    </>
  );
}
