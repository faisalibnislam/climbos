"use client";

import { useState, useTransition } from "react";
import { signOutEverywhere } from "@/app/user-settings-actions";
import { Button } from "@/components/ui";

/** Signs out every browser and device. Asks first, inline. */
export function SignOutEverywhere() {
  const [asking, setAsking] = useState(false);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className="text-[13px] font-medium">Sign out of all devices</p>
        <p className="text-xs text-fg-3">Ends every session, on every browser and phone, including this one.</p>
      </div>
      {asking ? (
        // TODO(ui-controls): swap to useConfirm().
        <div role="group" aria-label="Confirm signing out everywhere" className="flex flex-wrap items-center gap-2 rounded-[8px] bg-surface-2 p-3">
          <span className="text-[13px] text-fg-2">Sign out everywhere now?</span>
          <Button type="button" variant="danger" size="sm" disabled={pending} onClick={() => start(() => signOutEverywhere())}>
            {pending ? "Signing out…" : "Sign out everywhere"}
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setAsking(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button type="button" variant="secondary" className="w-fit" onClick={() => setAsking(true)}>
          Sign out of all devices
        </Button>
      )}
    </div>
  );
}
