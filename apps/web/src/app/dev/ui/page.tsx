import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Gallery } from "./gallery";

export const metadata: Metadata = { title: "UI gallery", robots: { index: false, follow: false } };

// Internal: every climbOS control in each state, for checking they look like one family.
// Only served in development; not linked from anywhere.
export default function UIGalleryPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <Gallery />;
}
