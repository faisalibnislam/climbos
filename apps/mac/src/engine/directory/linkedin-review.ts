import type { PGlite } from "@electric-sql/pglite";
import { PARTS } from "@climbos/leads/manual-run";
import type { DuckDBConnection } from "./duck";
import { rows } from "./duck";
import type { ChangeInput, DirectoryModel } from "./merged";
import { parseToken } from "./model";
import type { DirectoryStore } from "./store";
import { RestError, type RpcCaller, type RpcOverride } from "../local-supabase/rest";

// The LinkedIn profile a Directory enrich finds, and the email check's date (docs/action-results.md).
//
// Every paid LinkedIn search is kept as a note row (directory_changes, kind 'note', field 'linkedin_search',
// value the profile URL or '' when nothing matched, with the match's confidence), synced to the team, whether or
// not it was applied. A re-run within the part's freshness window (30 days) reuses it and never pays again.
// A confident match (the full name in the profile's title plus the company named) is saved to the record at once
// as a finding. A weaker one (first name only) is a "Possible LinkedIn" on the person until someone accepts it
// (an edit row) or rejects it; both write a 'linkedin_decision' note, so the same URL is never suggested again.

/** A match at least this sure is saved at once (pickProfile(): full name and company 0.8, first name and company 0.55). */
export const LINKEDIN_SAVE_MIN = 0.8;
export const LINKEDIN_SEARCH_FIELD = "linkedin_search";
export const LINKEDIN_DECISION_FIELD = "linkedin_decision";
const DAY = 86_400_000;

export type LinkedInSearch = { url: string | null; confidence: number; at: string; title: string | null };
export type LinkedInState = { search: LinkedInSearch | null; decided: Map<string, "accepted" | "rejected"> };

/** The latest LinkedIn search and every decision for these person keys. */
export async function linkedInStates(db: Pick<PGlite, "query">, keys: readonly string[]): Promise<Map<string, LinkedInState>> {
  const out = new Map<string, LinkedInState>();
  if (!keys.length) return out;
  const r = await db.query<{ k: string; field: string; value: string | null; confidence: number; at: string; detail: Record<string, unknown> }>(
    `select record_key as k, field, value, confidence, made_at::text as at, detail from public.directory_changes
      where record_key = any($1::text[]) and kind = 'note' and field in ($2, $3) order by made_at, id`,
    [keys, LINKEDIN_SEARCH_FIELD, LINKEDIN_DECISION_FIELD],
  );
  for (const x of r.rows) {
    const s = out.get(x.k) ?? { search: null, decided: new Map() };
    if (x.field === LINKEDIN_SEARCH_FIELD)
      s.search = { url: x.value || null, confidence: Number(x.confidence), at: new Date(x.at).toISOString(), title: typeof x.detail?.title === "string" ? x.detail.title : null };
    else if (x.value) s.decided.set(x.value, x.detail?.decision === "accepted" ? "accepted" : "rejected");
    out.set(x.k, s);
  }
  return out;
}

/** Whether a stored search is still fresh enough to reuse instead of paying again (the part's window; Force doesn't change it). */
export const searchReusable = (s: LinkedInSearch | null | undefined, now: number): s is LinkedInSearch =>
  !!s && now - Date.parse(s.at) < PARTS.linkedin.maxAgeDays * DAY;

/** A weak match nobody has decided on yet, for a person without a LinkedIn profile. */
export function candidateOf(state: LinkedInState | undefined, hasLinkedIn: boolean): LinkedInSearch | null {
  const s = state?.search;
  if (hasLinkedIn || !s?.url || s.confidence >= LINKEDIN_SAVE_MIN || state!.decided.has(s.url)) return null;
  return s;
}

export type PageExtras = { email_checked_at: string | null; email_checked_by: string | null; linkedin_candidate: { url: string; title: string | null; found_at: string } | null };

/**
 * For one page of search results: when each email was last checked (the email_status provenance, when it came from
 * a check), and a Possible LinkedIn waiting for review. One small query each, like pagePhones().
 */
export async function pageExtras(c: DuckDBConnection, store: DirectoryStore, db: Pick<PGlite, "query">, people: readonly { id: number; email: string | null; linkedin_url: string | null }[]): Promise<Map<number, PageExtras>> {
  const out = new Map<number, PageExtras>();
  const ids = people.map((p) => p.id).filter((x) => Number.isSafeInteger(x));
  if (!ids.length) return out;
  const prov = await rows<{ id: number; tok: string | null; email: string | null; linkedin_url: string | null }>(
    c,
    `select id, coalesce(prov.email_status, src_tok) as tok, email, linkedin_url from ${store.visibleSql()} where id in (${ids.join(", ")})`,
  );
  const keyOf = new Map<number, string>();
  for (const p of prov) {
    const k = p.email ? `e:${p.email}` : p.linkedin_url ? `l:${p.linkedin_url}` : null;
    if (k) keyOf.set(Number(p.id), k);
  }
  const states = await linkedInStates(db, [...new Set(keyOf.values())]);
  for (const p of prov) {
    const t = parseToken(p.tok);
    const checked = t && (t.source === "email_check" || t.source === "reacher") ? t : null;
    const cand = candidateOf(states.get(keyOf.get(Number(p.id)) ?? ""), !!p.linkedin_url);
    out.set(Number(p.id), {
      email_checked_at: checked ? new Date(checked.at).toISOString() : null,
      email_checked_by: checked ? checked.source : null,
      linkedin_candidate: cand ? { url: cand.url!, title: cand.title, found_at: cand.at } : null,
    });
  }
  return out;
}

/**
 * Accept or Reject a Possible LinkedIn (Find's person sheet), for anyone who can edit the workspace:
 *   rpc climbos_directory_linkedin_decide { ws, id, url, decision: "accept" | "reject" } -> { linkedin_url }
 * Accept saves it to the record (an edit row, folded in at once); both keep the decision so it isn't suggested again.
 */
export function linkedInDecide(ctx: {
  model: () => DirectoryModel;
  requireMember: (caller: RpcCaller, ws: unknown) => Promise<unknown>;
  canEdit: (caller: RpcCaller, ws: string) => Promise<boolean>;
}): RpcOverride {
  return async (a, caller) => {
    const ws = a.ws;
    if (typeof ws !== "string" || !UUID.test(ws)) throw new RestError(403, "42501", "Workspace not found.");
    await ctx.requireMember(caller, ws);
    if (!(await ctx.canEdit(caller, ws))) throw new RestError(403, "42501", "You can't change Directory records in this workspace.");
    const decision = a.decision === "accept" ? "accepted" : a.decision === "reject" ? "rejected" : null;
    if (!decision) throw new RestError(400, "22023", "Accept or reject the LinkedIn profile.");
    const id = Number(a.id);
    const m = ctx.model();
    const p = Number.isSafeInteger(id) && id > 0 ? await m.person(id) : null;
    if (!p) throw new RestError(404, "P0002", "That person isn't in the Directory any more.");
    const key = p.key as string;
    const cand = candidateOf((await linkedInStates(m.db, [key])).get(key), !!p.linkedin_url);
    if (!cand || cand.url !== a.url) throw new RestError(409, "P0001", "That possible LinkedIn profile was already decided. Reopen the person to see it.");
    const me = caller.claims.sub ?? null;
    const changes: ChangeInput[] = [{ record_key: key, person_id: id, kind: "note", field: LINKEDIN_DECISION_FIELD, value: cand.url, source: "edit", detail: { decision }, made_by: me, workspace_id: ws }];
    if (decision === "accepted") changes.push({ record_key: key, person_id: id, kind: "edit", field: "linkedin_url", value: cand.url, source: "edit", confidence: 1, made_by: me, workspace_id: ws });
    await m.addChanges(changes);
    if (decision === "accepted") await m.applyPending();
    return { linkedin_url: decision === "accepted" ? cand.url : null };
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
