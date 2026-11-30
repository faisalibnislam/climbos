import Link from "next/link";
import { Banner, buttonClass } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";

/**
 * "Some companies look like duplicates" above the Companies and People lists,
 * linking to the Duplicates page. Nothing when there are none. It asks
 * has_duplicates() (a cheap exact-key check that stops at the first pair),
 * not the full scan the Duplicates page runs. Render it inside a Suspense
 * boundary so the list doesn't wait for it.
 */
export async function DuplicatesBanner({ slug, workspaceId, kind }: { slug: string; workspaceId: string; kind: "companies" | "people" }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("has_duplicates", { ws: workspaceId, kind });
  // A hint, not the page's data: if the check fails the list still shows.
  if (error || !data) return null;
  return (
    <Banner
      tone="warn"
      action={
        <Link href={`/app/${slug}/leads/duplicates${kind === "people" ? "?kind=people" : ""}`} className={buttonClass("secondary", "sm")}>
          Review duplicates
        </Link>
      }
    >
      Some {kind === "companies" ? "companies" : "people"} look like the same record twice.
    </Banner>
  );
}
