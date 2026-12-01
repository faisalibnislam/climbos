"use client";

// The "⋯" menu on a Leads › Tenders row: save a tender, dismiss it, or put it back to new.

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setTenderStatus } from "@/app/intel-actions";
import { DropdownMenu, MenuItem, buttonClass, toast } from "@/components/ui";
import { MoreGlyph } from "../toolbar";

const CHOICES: { status: string; label: string; done: string }[] = [
  { status: "saved", label: "Save", done: "Saved" },
  { status: "dismissed", label: "Dismiss", done: "Dismissed" },
  { status: "new", label: "Move back to new", done: "Back to new" },
];

export function TenderRowMenu({ slug, id, status, title }: { slug: string; id: string; status: string; title: string }) {
  const router = useRouter();
  const [now, setNow] = useState(status);
  const [pending, start] = useTransition();
  const change = (next: (typeof CHOICES)[number]) => {
    const before = now;
    setNow(next.status);
    start(async () => {
      const r = await setTenderStatus(slug, id, next.status);
      if (r.ok) {
        toast(next.done, { tone: "success" });
        router.refresh();
      } else {
        setNow(before);
        toast("error" in r ? r.error : "We couldn't change the tender.", { tone: "error" });
      }
    });
  };
  return (
    <DropdownMenu
      align="end"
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
    </DropdownMenu>
  );
}
