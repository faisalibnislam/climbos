import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { DirectorySearchPreview } from "./preview";

export const metadata: Metadata = { title: "Directory search preview", robots: { index: false, follow: false } };

// Internal: the Mac app's Directory people search against an in-memory fake
// (lib/directory-search-fake.ts), for working on the screen without the local
// RPCs. Only served in development.
export default function DirectorySearchPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <DirectorySearchPreview />
    </Suspense>
  );
}
