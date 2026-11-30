// Run screen helpers for the content, ads, experiments and insights
// playbooks: one-click connect links for social accounts, ad accounts and
// Livoform (with the existing feedback import), who may use them, and what
// the preview says waits for approval. Pure, so the page stays simple.

import type { InputSpec } from "@climbos/runs";

export type ConnectLinkLike = { label: string; href: string | null };

const SOCIAL_FLOWS: { provider: string; flow: string; label: string }[] = [
  { provider: "social_linkedin", flow: "linkedin", label: "Connect LinkedIn" },
  { provider: "social_facebook", flow: "facebook", label: "Connect Facebook" },
  { provider: "social_x", flow: "x", label: "Connect X" },
  { provider: "social_threads", flow: "threads", label: "Connect Threads" },
];

/** Links for these playbooks' connection inputs, or null when the input is someone else's. */
export function contentConnectLinks(spec: InputSpec, slug: string): ConnectLinkLike[] | null {
  const providers = spec.providers ?? [];
  const ws = encodeURIComponent(slug);
  if (providers.some((p) => p.startsWith("social_"))) {
    return [
      ...SOCIAL_FLOWS.filter((f) => providers.includes(f.provider as never)).map((f) => ({ label: f.label, href: `/api/connections/social/${f.flow}/start?ws=${ws}` })),
      { label: "More networks", href: `/app/${slug}/calendar/connections` },
    ];
  }
  if (providers.includes("meta_ads") || providers.includes("google_ads")) {
    return [
      ...(providers.includes("meta_ads") ? [{ label: "Connect Meta Ads", href: `/api/connections/meta-ads/start?ws=${ws}` }] : []),
      ...(providers.includes("google_ads") ? [{ label: "Connect Google Ads", href: `/api/connections/google-ads/start?ws=${ws}` }] : []),
    ];
  }
  if (providers.includes("livoform")) {
    return [
      { label: "Import a CSV", href: `/app/${slug}/insights` },
      { label: "Connect Livoform", href: `/api/connections/livoform/start?ws=${ws}&back=insights` },
    ];
  }
  return null;
}

/** Editors may connect social accounts and Livoform, and import feedback; ad accounts and mailboxes are the owner's. */
export const editorsConnect = (spec: InputSpec) => {
  const providers = spec.providers ?? [];
  return providers.length > 0 && providers.every((p) => p.startsWith("social_") || p === "livoform");
};

/** What waits in Approvals, by the steps that ask for it. */
export function approvalNote(actions: readonly string[]): string {
  const posts = actions.some((a) => a.startsWith("content."));
  const pages = actions.some((a) => a.startsWith("experiments."));
  const emails = actions.some((a) => a.startsWith("outreach."));
  if (posts && !emails && !pages) return "Each post waits in Approvals, editable in Content, until you approve it. Nothing is posted before that.";
  if (pages && !emails && !posts) return "The page and the experiment wait in Approvals. Nothing goes live until you approve.";
  if (emails && !posts && !pages) return "Emails wait in Approvals, each one editable, until you approve them. They go from your own mailbox.";
  return "Everything that sends, posts or goes live waits in Approvals until you approve it.";
}
