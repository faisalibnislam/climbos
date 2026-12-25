"use client";
// A person's picture, or their initials when they have none. Teams use the same look in a square, with their logo when they have one.
import { useState } from "react";
import { initials } from "@/lib/format";
import { cx } from "./kit";

const SIZES = { xs: "size-5 text-[9px]", sm: "size-6 text-[10px]", md: "size-8 text-caption", lg: "size-16 text-title" } as const;
export type AvatarSize = keyof typeof SIZES;

/** `picture` is the address from the backend, which only teammates and staff can open. */
export function Avatar({ name, picture, size = "md", className }: { name: string; picture?: string | null; size?: AvatarSize; className?: string }) {
  const [broken, setBroken] = useState<string | null>(null), shown = picture && broken !== picture ? picture : null;
  return (
    <span aria-hidden className={cx("grid shrink-0 place-items-center overflow-hidden rounded-full bg-lime-soft font-semibold text-sage", SIZES[size], className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {shown ? <img src={shown} alt="" className="size-full object-cover" onError={() => setBroken(shown)} /> : initials(name) || "?"}
    </span>
  );
}

/** A team: its picture, which fills the box, or its initials. A logo that isn't square, such as one kept for reports, is shown whole on white. */
export function TeamAvatar({ name, logo, size = "md", className }: { name: string; logo?: string | null; size?: AvatarSize; className?: string }) {
  const [broken, setBroken] = useState<string | null>(null), [wide, setWide] = useState<string | null>(null), shown = logo && broken !== logo ? logo : null, fits = shown !== null && wide === shown;
  return (
    <span aria-hidden className={cx("grid shrink-0 place-items-center overflow-hidden rounded-control font-semibold", !shown ? "bg-sage text-surface" : cx("bg-white outline-1 -outline-offset-1 outline-black/10", fits && "p-0.5"), SIZES[size], className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {shown ? <img src={shown} alt="" className={fits ? "max-h-full max-w-full object-contain" : "size-full object-cover"} onError={() => setBroken(shown)}
        onLoad={({ currentTarget: { naturalWidth: w, naturalHeight: h } }) => setWide(Math.abs(w - h) > 0.1 * Math.max(w, h) ? shown : null)} /> : initials(name) || "?"}
    </span>
  );
}
