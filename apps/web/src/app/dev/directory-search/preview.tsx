"use client";

import { useState } from "react";
import { createFakeDirectoryClient } from "@/lib/directory-search-fake";
import { makeFakeJob } from "@/app/app/[slug]/leads/directory/search/job-view";
import { PeopleSearchRoute } from "@/app/app/[slug]/leads/directory/search/people-search-route";

const FakeJob = makeFakeJob();

/** Searches take 0.8 s here, so the progress bar (after 0.5 s) shows. */
export function DirectorySearchPreview() {
  const [client] = useState(() => createFakeDirectoryClient({ delayMs: 800, estimateAbove: 100 }));
  return (
    <div className="min-h-dvh bg-surface">
      <PeopleSearchRoute
        client={client}
        JobView={FakeJob}
        ws="00000000-0000-4000-8000-000000000000"
        slug="preview"
        canEdit
        lists={[
          { id: "11111111-1111-4111-8111-111111111111", name: "Dentists in Texas" },
          { id: "22222222-2222-4222-8222-222222222222", name: "Software, Series A" },
        ]}
        remaining={1200}
      />
    </div>
  );
}
