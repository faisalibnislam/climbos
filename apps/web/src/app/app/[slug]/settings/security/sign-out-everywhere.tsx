"use client";

import { useTransition } from "react";
import { signOutEverywhere } from "@/app/user-settings-actions";
import { Button, useConfirm } from "@/components/ui";

/** Signs out every browser and device, after asking in the climbOS dialog. */
export function SignOutEverywhere() {
  const [pending, start] = useTransition();
  const ask = useConfirm();
  return (
    <div className="flex flex-col gap-3">
      <div>
        <h3 className="text-section-title">Sign out of all devices</h3>
        <p className="text-meta text-fg-2">Ends every session, on every browser and phone, including this one.</p>
      </div>
      <Button
        type="button"
        variant="secondary"
        className="w-fit"
        pending={pending}
        onClick={async () => {
          const ok = await ask({
            title: "Sign out everywhere?",
            body: "Every browser and phone signed in to climbOS signs out now, including this one. You can sign in again with Google.",
            confirmLabel: "Sign out everywhere",
            destructive: true,
          });
          if (ok) start(() => signOutEverywhere());
        }}
      >
        Sign out of all devices
      </Button>
    </div>
  );
}
