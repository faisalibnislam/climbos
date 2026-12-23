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

/** A team: its logo on white when it has one, otherwise its initials. */
export function TeamAvatar({ name, logo, size = "md", className }: { name: string; logo?: string | null; size?: AvatarSize; className?: string }) {
  const [broken, setBroken] = useState<string | null>(null), shown = logo && broken !== logo ? logo : null;
  return (
    <span aria-hidden className={cx("grid shrink-0 place-items-center overflow-hidden rounded-control font-semibold", shown ? "border border-line-2 bg-white p-0.5" : "bg-sage text-surface", SIZES[size], className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {shown ? <img src={shown} alt="" className="max-h-full max-w-full object-contain" onError={() => setBroken(shown)} /> : initials(name) || "?"}
    </span>
  );
}

/** Crops a chosen file to its centre square and draws it at 256 pixels as WebP. Answers with Base64, as the server takes it. */
export async function squarePicture(file: File) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error("Use a PNG, JPEG or WebP picture.");
  if (file.size > 2_000_000) throw new Error("Use a picture under 2 MB.");
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error("That picture can’t be opened. Try another."); });
  const side = Math.min(bitmap.width, bitmap.height), canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  canvas.getContext("2d")!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256);
  bitmap.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/webp", 0.86));
  if (!blob) throw new Error("That picture can’t be opened. Try another.");
  const data = await new Promise<string>((done, fail) => { const r = new FileReader(); r.onload = () => done(String(r.result).split(",")[1] ?? ""); r.onerror = fail; r.readAsDataURL(blob); });
  return data;
}
