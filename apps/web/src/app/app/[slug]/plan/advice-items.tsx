import Link from "next/link";
import { MODULE_PATHS, type AdvisorModule } from "@climbos/plan/advisor";
import { setAdviceStatus } from "@/app/advisor-actions";
import { Pill } from "@/components/ui";
import { IconArrowRight, IconCheck } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";

/** Recommendations from Ask climbOS that the owner added to their plan. */
export async function AdviceItems({ slug, workspaceId, canEdit }: { slug: string; workspaceId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const { data } = await supabase
    .from("advisor_recommendations")
    .select("id, title, why, module, effort, question_id, status_changed_at")
    .eq("workspace_id", workspaceId)
    .eq("status", "planned")
    .order("status_changed_at", { ascending: false })
    .limit(20);
  const items = data ?? [];
  if (!items.length) return null;
  const base = `/app/${slug}`;
  return (
    <section className="mx-6 mt-6 flex flex-col gap-2 rounded-lg border border-line bg-surface p-4" aria-labelledby="advice-items">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="advice-items" className="text-[13px] font-medium">From Ask climbOS</h2>
        <Link href={`${base}/ask`} className="text-xs text-sage hover:underline">Ask another question</Link>
      </div>
      <ul className="flex flex-col divide-y divide-line">
        {items.map((r) => {
          const area = MODULE_PATHS[r.module as AdvisorModule];
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1 basis-64">
                <Link href={`${base}/ask?q=${r.question_id}`} className="text-[13px] font-medium hover:underline">{r.title}</Link>
                <p className="line-clamp-1 text-xs text-fg-3">{r.why}</p>
              </div>
              <Pill>{r.effort === "small" ? "Small effort" : r.effort === "medium" ? "Medium effort" : "Large effort"}</Pill>
              {area ? (
                <Link href={`${base}/${area.path}`} className="inline-flex items-center gap-1 text-xs text-sage hover:underline">
                  {area.label} <IconArrowRight />
                </Link>
              ) : null}
              {canEdit ? (
                <form action={setAdviceStatus}>
                  <input type="hidden" name="slug" value={slug} />
                  <input type="hidden" name="rec" value={r.id} />
                  <input type="hidden" name="status" value="done" />
                  <button type="submit" className="inline-flex h-7 items-center gap-1 rounded-md border border-line-2 px-2 text-xs hover:bg-surface-2">
                    <IconCheck /> Done
                  </button>
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
