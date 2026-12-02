"use client";

// The "⋯" menu on a Leads › Signals row: dismiss a signal, mark it a
// duplicate or contradicted, or make it active again. The change is kept in
// the signal's history and the scores follow on the next refresh.

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setSignalStatus } from "@/app/intel-actions";
import { DropdownMenu, MenuItem, buttonClass, toast } from "@/components/ui";
import { MoreGlyph } from "../toolbar";
import { useRecheck, type RecheckCompany } from "@/components/manual-run/recheck";

const CHOICES: { status: string; label: string; done: string }[] = [
  { status: "dismissed", label: "Dismiss", done: "Dismissed" },
  { status: "duplicate", label: "Mark as a duplicate", done: "Marked as a duplicate" },
  { status: "contradicted", label: "Mark as contradicted", done: "Marked as contradicted" },
  { status: "active", label: "Make active again", done: "Active again" },
];

export function SignalRowMenu({ slug, id, status, title, company, canPay = false }: { slug: string; id: string; status: string; title: string; company?: RecheckCompany | null; canPay?: boolean }) {
  // Re-check the company behind the row (Check buying intent).
  const recheck = useRecheck(slug, company, canPay);
  const router = useRouter();
  const [now, setNow] = useState(status);
  const [pending, start] = useTransition();
  const change = (next: (typeof CHOICES)[number]) => {
    const before = now;
    setNow(next.status);
    start(async () => {
      const r = await setSignalStatus(slug, id, next.status);
      if (r.ok) {
        toast(next.done, { tone: "success", description: "Scores follow on the next refresh." });
        router.refresh();
      } else {
        setNow(before);
        toast("error" in r ? r.error : "We couldn't change the signal.", { tone: "error" });
      }
    });
  };
  return (
    <>
    {/* contextMenu: also the row's right-click menu in the Mac app. */}
    <DropdownMenu
      align="end"
      contextMenu="row"
      trigger={
        <button type="button" disabled={pending} aria-label={`Actions for ${title}`} className={buttonClass("ghost", "md", "w-8 px-0")}>
          <MoreGlyph />
        </button>
      }
    >
      {CHOICES.filter((c) => c.status !== now).map((c) => (
        <MenuItem key={c.status} onClick={() => change(c)}>
          {c.label}
        </MenuItem>
      ))}
      {recheck.item}
    </DropdownMenu>
    {recheck.dialog}
    </>
  );
}
