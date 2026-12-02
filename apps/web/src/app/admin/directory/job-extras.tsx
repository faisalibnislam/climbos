import Link from "next/link";
import { retryDirectoryJob } from "@/app/admin-directory-actions";
import { ActionForm } from "../action-form";

// Two small parts of a Recent jobs row in the Mac app (Admin › Directory): Retry on a failed job, and the engine's note
// on why a run made no paid checks, with a link to where the keys are set up.

/** Retry for a failed job: enrichment carries on after the last batch it saved. */
export function RetryJob({ id }: { id: string }) {
  return (
    <ActionForm action={retryDirectoryJob} submit="Retry" pending="Queuing…" size="sm" variant="secondary" inline>
      <input type="hidden" name="id" value={id} />
    </ActionForm>
  );
}

/** The engine's note (for example "No LinkedIn lookups: add a web search key…") and its set-up link. */
export function JobNote({ note, link }: { note: unknown; link?: unknown }) {
  if (typeof note !== "string" || !note) return null;
  return (
    <p className="text-meta text-fg-2">
      {note}
      {typeof link === "string" && link.startsWith("/admin/") ? (
        <>
          {" "}
          <Link href={link} className="font-medium text-fg underline underline-offset-2 hover:text-fg-2">
            Set up keys
          </Link>
        </>
      ) : null}
    </p>
  );
}
