import type { PageData } from "@/lib/landing";

export type PageRow = {
  id: string;
  status: "draft" | "published";
  data: PageData;
  published_data: PageData | null;
  published_seo: Record<string, string | null> | null;
  title: string;
  seo_title: string | null;
  seo_description: string | null;
  theme_color: string;
  publish_approval_id: string | null;
};

type Tone = "neutral" | "good" | "warn" | "bad" | "info";

/** Live, draft, unpublished changes and waiting-for-approval, as the list and detail pages show them. */
export function pageState(p: PageRow, pendingApprovals: Set<string>) {
  const live = p.status === "published";
  const seo = { title: p.title, seo_title: p.seo_title, seo_description: p.seo_description, theme_color: p.theme_color };
  const seoChanged = (Object.keys(seo) as (keyof typeof seo)[]).some((k) => (seo[k] ?? null) !== (p.published_seo?.[k] ?? null));
  // Both documents come from jsonb, which orders keys the same way, so equal ones stringify the same.
  const changed = live && (seoChanged || JSON.stringify(p.data) !== JSON.stringify(p.published_data));
  const waiting = Boolean(p.publish_approval_id && pendingApprovals.has(p.publish_approval_id));
  const pills: { label: string; tone: Tone }[] = [live ? { label: "Live", tone: "good" } : { label: "Draft", tone: "neutral" }];
  if (changed) pills.push({ label: "Unpublished changes", tone: "warn" });
  if (waiting) pills.push({ label: "Waiting for approval", tone: "info" });
  return { live, changed, waiting, pills };
}

/** The UTC date 30 days ago (YYYY-MM-DD), for the views and responses windows. */
export function thirtyDaysAgo(): string {
  return new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
}
