import type { Metadata } from "next";
import { Suspense } from "react";
import { PageBody, PageHeader, PageSkeleton } from "@/components/ui";
import { getDataSources, getPaidFinders, getSettings, getSourceRuns, listSecrets } from "@/lib/admin";
import { isOwner } from "../gate";
import { rankFileState } from "../rank-file-actions";
import { SourcesView } from "./sources-view";

export const metadata: Metadata = { title: "Data sources" };

// Admin › Data sources (Owner and Admins; docs/intelligence-plan.md, step 5): every
// source climbOS reads, whether it's on and working, this month's use and cost,
// its limits and terms, its switch and its key. Keys are sealed on save and only
// their last four characters ever come back. Customers never see this page.

// The list itself is in sources-view.tsx.

export default function DataSourcesPage() {
  return (
    <>
      <PageHeader title="Data sources" description="What climbOS reads, what it costs this month, and the switches and keys for each." />
      <PageBody>
        <Suspense fallback={<PageSkeleton tiles={0} rows={6} header={false} label="Loading data sources" />}>
          <Sources />
        </Suspense>
      </PageBody>
    </>
  );
}

async function Sources() {
  // A failure (including a Member, refused by admin_data_sources) throws to admin/error.tsx.
  const [data, settingsRows, secrets, canChange, runs, rankFile, paidFinders] = await Promise.all([getDataSources(), getSettings(), listSecrets(), isOwner(), getSourceRuns(), rankFileState(), getPaidFinders()]);
  return <SourcesView data={data} settingsRows={settingsRows} secrets={secrets} canChange={canChange} runs={runs} rankFile={rankFile} paidFinders={paidFinders} />;
}
