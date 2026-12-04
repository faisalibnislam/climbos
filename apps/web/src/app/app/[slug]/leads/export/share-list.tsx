"use client";

// The Companies list's Share… in climbOS for Mac: the list as the same CSV as Export companies, through the Mac's Share
// menu (components/desktop/share.tsx). Nothing on the website.

import { ShareButton } from "@/components/desktop/share";

export function ShareLeadsButton({ slug, kind = "companies", filters }: { slug: string; kind?: "companies" | "people"; filters?: string }) {
  const date = new Date().toISOString().slice(0, 10);
  return (
    <ShareButton
      file={{
        name: `${slug}-${kind}-${date}.csv`,
        build: async () => (await (await import("./route.desktop")).buildExport({ slug, kind, scope: filters === undefined ? undefined : { filters } })).csv,
      }}
    />
  );
}
