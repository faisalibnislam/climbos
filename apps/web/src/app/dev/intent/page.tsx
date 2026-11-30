import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { IntentPreview } from "./preview";

export const metadata: Metadata = { title: "Intent preview", robots: { index: false, follow: false } };

// Internal: the buying-intent components with sample data, for checking them
// without a database that has the intent migrations. Only served in development.
export default function IntentPreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <Preview />
    </Suspense>
  );
}

async function Preview() {
  // Sample dates are relative to now: render at request time.
  await connection();
  return <IntentPreview />;
}
