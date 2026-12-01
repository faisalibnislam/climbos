"use server";

// The SEO pages' real visitors' numbers (Chrome UX Report) and Common Crawl
// link ranks: reading the workspace's site and its competitors again when
// today's answers aren't saved yet, and the competitor list itself.

import { refresh } from "next/cache";
import { siteDomain } from "@climbos/seo";
import { keyPagesFrom, rankStatus, refreshSites } from "@/lib/site-metrics";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

export type RefreshResult = { error?: string; read: number; rankPreparing: { percent: number; detail: string } | null };

/** Reads the workspace's own site and its competitors where today's answers are missing (or all of them, when forced). */
export async function refreshSiteMetrics(slug: string, opts: { force?: boolean } = {}): Promise<RefreshResult> {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found.", read: 0, rankPreparing: null };
  const supabase = await createClient();
  const [profile, audit, competitors] = await Promise.all([
    supabase.from("business_profiles").select("website_url").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("site_audits").select("url, issues").eq("workspace_id", ws.id).eq("status", "done").order("started_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("seo_competitors").select("domain").eq("workspace_id", ws.id).order("created_at"),
  ]);
  const own = (audit.data?.url as string | undefined) ?? (profile.data?.website_url as string | undefined) ?? null;
  const pages = ((audit.data?.issues ?? []) as { pages?: string[] }[]).flatMap((i) => i.pages ?? []);
  const sites = [
    ...(own ? [{ site: own, keyUrls: keyPagesFrom(pages, own) }] : []),
    ...((competitors.data ?? []) as { domain: string }[]).map((c) => ({ site: c.domain })),
  ];
  if (!sites.length) return { read: 0, rankPreparing: null };
  try {
    const r = await refreshSites(ws.id, sites, opts);
    if (r.checks.length) refresh();
    const failed = r.checks.find((c) => c.crux && !c.crux.ok);
    return { read: r.checks.length, rankPreparing: r.rankPreparing, ...(failed && failed.crux && !failed.crux.ok ? { error: failed.crux.error } : {}) };
  } catch {
    return { error: "Couldn't read the sites just now; climbOS tries again next time.", read: 0, rankPreparing: null };
  }
}

/** How far Common Crawl's rank file is (downloaded once, on this computer). */
export async function siteRankStatus(): Promise<{ state: string; percent: number; detail: string }> {
  const s = await rankStatus();
  if (s.state === "downloading" || s.state === "building") return { state: s.state, percent: s.percent, detail: s.detail };
  return { state: s.state, percent: s.state === "ready" ? 100 : 0, detail: "" };
}

export async function addCompetitor(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role === "viewer") return { error: "Only owners and editors can change competitors." };
  const domain = siteDomain(String(fd.get("site") ?? ""));
  if (!domain) return { error: "Enter a website, like rival.com." };
  const supabase = await createClient();
  const { error } = await supabase.from("seo_competitors").insert({ workspace_id: ws.id, domain });
  if (error) return { error: error.code === "23505" ? "That site is already on the list." : /at most five/i.test(error.message) ? "Compare with up to five competitors." : "Couldn't add it." };
  refresh();
  return { ok: "Added" };
}

export async function removeCompetitor(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role === "viewer") return { error: "Only owners and editors can change competitors." };
  const domain = siteDomain(String(fd.get("domain") ?? ""));
  if (!domain) return { error: "Not found." };
  const supabase = await createClient();
  const { error } = await supabase.from("seo_competitors").delete().eq("workspace_id", ws.id).eq("domain", domain);
  if (error) return { error: "Couldn't remove it." };
  refresh();
  return { ok: "Removed" };
}
