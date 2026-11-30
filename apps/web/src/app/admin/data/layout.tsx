import type { Metadata } from "next";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { DataTabs } from "./data-ui";

export const metadata: Metadata = { title: "Data" };

/** Admin › Data (Mac app only, docs/Plan.md 10.20): Overview, Imports, Privacy, Backups and Storage. */
export default function DataLayout({ children }: { children: ReactNode }) {
  if (!CLIMBOS_LOCAL) notFound();
  return (
    <>
      <PageHeader title="Data" description="Everything stored in the directory on this Mac: imports, privacy, backups and disk." tabs={<DataTabs />} />
      {children}
    </>
  );
}
