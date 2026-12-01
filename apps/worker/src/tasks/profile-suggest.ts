// profile_suggest ("Suggest again" in Settings › Business profile): reads the
// team's own website (the home page and up to five pages about what it does,
// who it serves and what it sells; robots.txt and the crawl delay respected,
// one page at a time) and any text pasted with the request, and proposes
// profile fields, each with the snippet it came from
// (packages/leads/src/business-profile/suggest.ts). Local models first (GLiNER, e5,
// small Qwen on the Mac); the cloud only when the local answer fails its
// checks, as AI feature profile_suggest (1 credit, the workspace's AI limits).
// Pending suggestions from the last run are replaced; decided ones stay.
// Nothing here changes the profile: the person accepts, edits or dismisses.

import { Output, generateText, jsonSchema, type LanguageModel } from "ai";
import { BlockedUrlError, isHtml, loadRobots, normaliseStart, safeFetch, sameSite } from "@climbos/leads";
import {
  alreadyInProfile,
  cleanProfile,
  suggestProfile,
  sourceFromHtml,
  PASTED_URL,
  SUGGESTION_SCHEMA,
  type ProfileCloud,
  type ProfileExtractor,
  type ProfileModels,
  type SourcePage,
} from "@climbos/leads/business-profile";
import { fenceData, runAiWith, usageOf, type CreateModelOptions } from "@climbos/plan/ai";
import { workspaceAiPorts } from "../ai";
import type { Database } from "../db";
import { PermanentError, runRequest, type JobContext } from "./context";

export type ProfileSuggestDeps = {
  db: Database;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  env?: NodeJS.ProcessEnv;
  createModel?: (o: CreateModelOptions) => LanguageModel;
  /** This Mac's local models (null answers when a model isn't installed or its switch is off). */
  models?: ProfileModels | null;
  /** feat/ai-profiles' company profile extractor, when it lands. */
  extractor?: ProfileExtractor | null;
};

export const MAX_PAGES = 6;
const PAGE_TIMEOUT_MS = 10_000;
const MIN_GAP_MS = 1_000;
const PASTED_MAX = 20_000;
const WANTED = /about|who-we-are|company|our-story|services?|products?|solutions?|what-we-do|industr|sectors?|customers?|clients?|case-stud|pricing|plans|for-/i;

/** The team's site, politely: robots.txt, its crawl delay (at least a second), same site only, at most MAX_PAGES pages. */
export async function readOwnSite(url: string, o: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; onPage?: (n: number, url: string) => void } = {}): Promise<{ pages: SourcePage[]; note: string | null }> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const start = new URL(normaliseStart(url));
  const robots = await loadRobots(start.origin, o.fetch, PAGE_TIMEOUT_MS);
  if (!robots.isAllowed(start.href)) return { pages: [], note: robots.unavailable ? "Your website didn't answer, so nothing was read." : "Your website's robots.txt asks bots not to read it, so nothing was read." };
  const gap = Math.max(MIN_GAP_MS, robots.crawlDelayMs);
  const pages: SourcePage[] = [];
  const queue: string[] = [start.href];
  const seen = new Set<string>();
  let home: URL | null = null;
  while (queue.length && pages.length < MAX_PAGES) {
    const next = queue.shift()!;
    if (seen.has(next)) continue;
    seen.add(next);
    if (pages.length) await sleep(gap);
    try {
      const res = await safeFetch(next, { fetch: o.fetch, timeoutMs: PAGE_TIMEOUT_MS, maxBytes: 1_500_000 });
      if (res.status >= 400 || !isHtml(res.headers, res.body)) continue;
      const at = new URL(res.url);
      home ??= at;
      pages.push(sourceFromHtml(at.href, res.body));
      o.onPage?.(pages.length, at.href);
      if (pages.length === 1) {
        // Links on the home page to pages about what the team does, who it serves and what it sells.
        const links = [...res.body.matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)].map((m) => m[1]!);
        const wanted: string[] = [];
        for (const raw of links) {
          try {
            const u = new URL(raw, at);
            u.hash = "";
            u.search = "";
            if (!/^https?:$/.test(u.protocol) || !sameSite(u, at) || !WANTED.test(u.pathname) || /\.(pdf|jpe?g|png|gif|svg|zip|docx?)$/i.test(u.pathname) || !robots.isAllowed(u.href)) continue;
            if (!wanted.includes(u.href) && u.href !== at.href) wanted.push(u.href);
          } catch {
            /* not a link */
          }
        }
        // Shorter paths first ("/services" before "/services/x/y").
        queue.push(...wanted.sort((a, b) => a.split("/").length - b.split("/").length || a.length - b.length).slice(0, MAX_PAGES * 2));
      }
    } catch (e) {
      if (e instanceof BlockedUrlError) return { pages, note: "That website address can't be read." };
    }
  }
  return { pages, note: pages.length ? null : "Your website couldn't be read just now." };
}

/** The answer's shape, for the provider; parseModelSuggestions() checks every item against the pages anyway. */
const cloudSchema = jsonSchema<{ suggestions: unknown[] }>(SUGGESTION_SCHEMA as unknown as Parameters<typeof jsonSchema>[0]);

const MESSAGES = {
  off: "AI isn't set up for this workspace.",
  unavailable: "AI isn't available right now.",
  notSaved: "The AI run couldn't be recorded.",
  failure: () => "The AI answer didn't pass climbOS's checks.",
};

export function makeProfileSuggest(deps: ProfileSuggestDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "profile_suggest", payload, ctx, async (request, progress) => {
      const ws = request.workspaceId;
      const actor = request.requestedBy;
      if (!actor) throw new PermanentError("This job has no owner.");
      const pasted = typeof request.payload.pasted === "string" ? request.payload.pasted.trim().slice(0, PASTED_MAX) : "";
      const row = await deps.db.asService(async (q) => (await q.query<{ website_url: string | null; profile: unknown }>("select website_url, profile from public.business_profiles where workspace_id = $1", [ws])).rows[0]);
      const website = typeof request.payload.website === "string" && request.payload.website.trim() ? request.payload.website.trim() : (row?.website_url ?? null);
      if (!website && !pasted) throw new PermanentError("Add your website (or paste a description) first.");

      progress.report({ stage: "Reading your website", detail: website ? `${new URL(normaliseStart(website)).hostname}, at most ${MAX_PAGES} pages, one at a time` : "Only the text you pasted", percent: 5 });
      const site = website ? await readOwnSite(website, { fetch: deps.fetch, sleep: deps.sleep, onPage: (n, url) => progress.report({ stage: "Reading your website", detail: `Page ${n} of up to ${MAX_PAGES}: ${new URL(url).pathname}`, percent: 5 + n * 5 }) }) : { pages: [], note: null };
      const pages = [...site.pages, ...(pasted ? [{ url: PASTED_URL, text: pasted }] : [])];
      if (!pages.length) throw new PermanentError(site.note ?? "There was nothing to read.");

      progress.report({ stage: "Suggesting with local AI", detail: deps.models ? "GLiNER for lists, e5 for industries, Qwen for descriptions and pains (slowest step)" : "Rules only on this computer; the cloud fills in if they find little", percent: 40 });
      const cloud: ProfileCloud = {
        label: "cloud",
        json: async (prompt) => {
          const ports = workspaceAiPorts({ db: deps.db, workspaceId: ws, actor, ...(deps.env ? { env: deps.env } : {}), ...(deps.createModel ? { createModel: deps.createModel } : {}) });
          const r = await runAiWith(ports, {
            feature: "profile_suggest",
            target: ws,
            tier: "analysis",
            messages: MESSAGES,
            call: async (model) => {
              try {
                const result = await generateText({ model, prompt: fenceData("pages", prompt), output: Output.object({ schema: cloudSchema }), temperature: 0.1, maxRetries: 1 });
                const out = result.output as { suggestions?: unknown } | null;
                return out && Array.isArray(out.suggestions) ? { ok: true as const, output: out, usage: usageOf(result.usage) } : { ok: false as const, reason: "answer didn't match", usage: usageOf(result.usage), failure: "rejected" as const };
              } catch (e) {
                return { ok: false as const, reason: e instanceof Error ? e.message : String(e), usage: usageOf(undefined), failure: "provider_error" as const };
              }
            },
          });
          return r.ok ? r.output : null;
        },
      };
      const run = await suggestProfile(pages, { models: deps.models ?? null, cloud, extractor: deps.extractor ?? null });

      progress.report({ stage: "Checking each suggestion against its source", detail: `${run.suggestions.length} kept, ${run.dropped} dropped for a quote not on the page`, percent: 85 });
      const profile = cleanProfile(row?.profile ?? {});
      const fresh = run.suggestions.filter((s) => !alreadyInProfile(profile, s));
      progress.report({ stage: "Saving suggestions", detail: `${fresh.length} new`, percent: 92 });
      await deps.db.asService(async (q) => {
        await q.query("update public.business_profile_suggestions set status = 'superseded' where workspace_id = $1 and status = 'pending'", [ws]);
        if (fresh.length) {
          await q.query(
            `insert into public.business_profile_suggestions (workspace_id, field, value, source_url, source_snippet, method, confidence, request_id)
             select $1, x.field, x.value, left(x.url, 2000), left(x.snippet, 400), x.method, x.confidence, $3
             from jsonb_to_recordset($2::jsonb) as x(field text, value jsonb, url text, snippet text, method text, confidence real)`,
            [ws, JSON.stringify(fresh.map((s) => ({ field: s.field, value: s.value, url: s.source.url, snippet: s.source.snippet, method: s.method, confidence: s.confidence }))), request.id],
          );
        }
      });
      ctx.log.info("profile suggestions", { workspace_id: ws, pages: pages.length, suggestions: fresh.length, used: run.used, dropped: run.dropped, cloud: run.cloud });
      return { pages: pages.map((p) => p.url), suggestions: fresh.length, used: run.used, dropped: run.dropped, cloud: run.cloud, note: site.note };
    });
}
