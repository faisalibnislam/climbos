import type { Metadata } from "next";
import { Suspense } from "react";
import { FindForm } from "./find-form";

export const metadata: Metadata = { title: "Find leads" };
export const maxDuration = 60;

export default function FindLeads({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <div className="flex flex-col gap-4 p-6">
      <Suspense fallback={<div className="h-24 animate-pulse rounded-lg bg-hover" />}>
        <FindForm params={params} />
      </Suspense>
    </div>
  );
}
