"use client";
// Someone's picture, and a group of visitors at a glance. Apart from the page that changes groups, since every report shows them and hardly ever needs that page.
import Link from "next/link";
import { useState } from "react";
import { faceOf, faceUrl, type Persona } from "@climbos/engine";
import { initials, plural } from "@/lib/format";
import { cx, textLink } from "@/ui/kit";
import type { Set as Group } from "./app";

/** A visitor's picture, made by AI. It only ever stands beside the name. Initials show when it can't load. */
export function Badge({ person, size = 32 }: { person: Persona; size?: number }) {
  const src = faceUrl(faceOf(person), size > 64 ? 512 : 128), [broken, setBroken] = useState("");
  return (
    <span aria-hidden className="grid shrink-0 place-items-center overflow-hidden rounded-full bg-lime-soft font-medium text-sage" style={{ width: size, height: size, fontSize: size * 0.38 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {broken === src ? initials(person.name) : <img src={src} alt="" width={size} height={size} loading="lazy" decoding="async" draggable={false} onError={() => setBroken(src)} className="size-full object-cover" />}
    </span>
  );
}

/** A short look at a group: some faces, who they are, and a way to see them all. Used where a test picks its visitors. */
export function Glance({ set }: { set: Group }) {
  const p = set.people, ages = p.map((x) => x.age), phones = p.filter((x) => x.device === "phone").length, countries = new Set(p.map((x) => x.country)).size, needs = p.filter((x) => x.need !== "none").length;
  const facts = p.length ? [plural(p.length, "person", "people"), `aged ${Math.min(...ages)} to ${Math.max(...ages)}`, plural(countries, "country", "countries"), `${phones} on phones, ${p.length - phones} on computers`, ...(needs ? [`${needs} with an access need`] : [])] : ["Nobody in this group yet"];
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2 py-3 @min-[640px]/page:flex-nowrap">
      <span className="flex shrink-0 pt-0.5">{p.slice(0, 5).map((x, n) => <span key={x.id} className={cx("rounded-full ring-2 ring-surface", n > 0 && "-ml-2")}><Badge person={x} size={28} /></span>)}</span>
      <div className="order-last flex min-w-0 basis-full flex-col @min-[640px]/page:order-none @min-[640px]/page:flex-1 @min-[640px]/page:basis-0 gap-0.5">
        <span className="text-meta text-fg-2">{facts.join(" · ")}</span>
        {set.about && <p className="text-fg">{set.about}</p>}
      </div>
      <Link href={`/app/visitors?set=${encodeURIComponent(set.id)}`} className={cx(textLink, "ml-auto shrink-0 pt-0.5 text-meta")}>See people</Link>
    </div>
  );
}
