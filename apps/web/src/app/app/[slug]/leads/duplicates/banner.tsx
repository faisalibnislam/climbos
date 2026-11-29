import Link from "next/link";
import { createClient } from "@/lib/supabase/server";

const MAX = 100;

/**
 * "3 possible duplicates" above the Companies and People lists, linking to the
 * Duplicates page. Nothing when there are none. Render it inside a Suspense
 * boundary so the list doesn't wait for it.
 */
export async function DuplicatesBanner({ slug, workspaceId, kind }: { slug: string; workspaceId: string; kind: "companies" | "people" }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc(kind === "companies" ? "duplicate_companies" : "duplicate_contacts", { ws: workspaceId, max_groups: MAX });
  const n = error ? 0 : ((data ?? []) as unknown[]).length;
  if (!n) return null;
  return (
    <p role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-soft px-4 py-2 text-[13px] text-amber">
      <span>
        {n >= MAX ? `${MAX}+` : n} possible {n === 1 ? "duplicate" : "duplicates"} among your {kind === "companies" ? "companies" : "people"}.
      </span>
      <Link href={`/app/${slug}/leads/duplicates${kind === "people" ? "?kind=people" : ""}`} className="font-medium underline-offset-2 hover:underline">
        Review and merge
      </Link>
    </p>
  );
}
