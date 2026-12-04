"use client";

// A company removed from Companies: the note at the top of its page, with Restore.

import { Banner, Button } from "@/components/ui";
import { useRemoveAction } from "../remove-actions";

export function RemovedBanner({ slug, id, canEdit }: { slug: string; id: string; canEdit: boolean }) {
  const restore = useRemoveAction(slug, { kind: "removed" });
  return (
    <Banner
      tone="info"
      action={
        canEdit ? (
          <Button type="button" size="sm" variant="secondary" pending={restore.pending} onClick={() => restore.run({ ids: [id] })}>
            Restore
          </Button>
        ) : null
      }
    >
      Removed from Companies. It's hidden from lists and search; its people and data stay.
    </Banner>
  );
}
