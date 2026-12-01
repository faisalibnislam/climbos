"use client";

// The "⋯" menu on a signal: dismiss it, mark it a duplicate or contradicted, or make it active again.
// Each change is kept in the signal's history.

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { setSignalStatus } from "@/app/intel-actions";
import { DropdownMenu, MenuItem, buttonClass, toast } from "@/components/ui";
import { MoreGlyph } from "../../toolbar";

const OPTIONS = [
  { status: "dismissed", label: "Dismiss" },
  { status: "duplicate", label: "Mark as a duplicate" },
  { status: "contradicted", label: "Mark as contradicted" },
  { status: "active", label: "Make active again" },
] as const;

export function SignalMenu({ slug, id, status }: { slug: string; id: string; status: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const set = (next: string) =>
    start(async () => {
      const r = await setSignalStatus(slug, id, next);
      if (r.ok) {
        toast(next === "active" ? "Signal is active again" : "Signal updated", { tone: "success" });
        router.refresh();
      } else toast(r.error, { tone: "error" });
    });
  return (
    <DropdownMenu
      align="end"
      trigger={
        <button type="button" aria-label="Change this signal" disabled={pending} className={buttonClass("ghost", "sm")}>
          <MoreGlyph />
        </button>
      }
    >
      {OPTIONS.filter((o) => o.status !== status).map((o) => (
        <MenuItem key={o.status} onClick={() => set(o.status)} tone={o.status === "dismissed" ? "danger" : "default"}>
          {o.label}
        </MenuItem>
      ))}
    </DropdownMenu>
  );
}
