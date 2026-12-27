// The rules of /v1/messages, where requests to Claude come in from the website and from tests on a Mac: what may be asked, who pays, and what goes back.
// The runner and Convex (convex/messages.ts) both answer there, and both read them here.
import { ClaudeError, jobs, MOST_SEARCHES, type Request } from "@climbos/engine/claude";
import { CloudError } from "../client";
import type { Charge, Payer } from "./send";

/** A request that is refused before anything is set aside for it. */
export class Bad extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }
export const TOO_LARGE = () => new Bad(413, "too_large", "That request is too large.");
const unread = () => new Bad(400, "invalid", "That request can’t be read.");

/** What the person is doing, such as one Create visitors, so its calls show as one line in Spending. */
function action(header: string) {
  try {
    const a = JSON.parse(decodeURIComponent(header)) as Record<string, unknown>;
    return typeof a.id === "string" && typeof a.label === "string" && typeof a.kind === "string" ? { act: { id: a.id.slice(0, 80), label: a.label.slice(0, 160), kind: a.kind.slice(0, 20) } } : {};
  } catch { return {}; }
}
/** Who pays, by the request's headers. A test played on a Mac pays with its lease. The web server pays for a person, and then there is no test. The books check both. */
export function payerOf(header: (name: string) => string | null | undefined): { by: Payer; run: string | null } {
  const token = /^Bearer (.+)$/.exec(header("authorization") ?? "")?.[1], team = header("x-climbos-team") ?? "", run = header("x-climbos-run") || null;
  if (!token || (!run && !team)) throw new Bad(401, "signed_out", "Sign in to climbOS first.");
  return { by: run ? { lease: token } : { token, team, ...action(header("x-climbos-act") ?? "") }, run };
}

/** What a request says Claude holds already. Only a test sends one after the other that start the same, so nobody else has less set aside for saying so. */
function sharedOf(s: Request["shared"]): Pick<Request, "shared"> {
  if (!s || typeof s !== "object" || !Number.isFinite(s.letters) || !Number.isFinite(s.pictures)) return {};
  return { shared: { letters: s.letters, pictures: s.pictures, ...(Number.isFinite(s.until) ? { until: s.until } : {}) } };
}
/** Only what climbOS's own engine asks for. This isn't a general way to use Claude. */
export function parse(raw: string, test: boolean): Request {
  let b: Partial<Request>;
  try { b = JSON.parse(raw) as Partial<Request>; } catch { throw unread(); }
  // Only a test may search the web, with a plain question and nothing else.
  const s = b?.search, asks = test && typeof s === "object" && s !== null && Number.isInteger(s.most) && s.most > 0 && s.most <= MOST_SEARCHES && (s.country === undefined || /^[A-Z]{2}$/.test(s.country)) && !b.system?.length && !b.tools?.length && !b.schema;
  if (b?.search && !asks) throw unread();
  const ok = b && typeof b.model === "string" && Array.isArray(b.system) && Array.isArray(b.messages) && b.messages.length > 0 && Array.isArray(b.tools) && ["low", "medium", "high"].includes(b.effort ?? "")
    && Number.isInteger(b.maxTokens) && b.maxTokens! > 0 && b.maxTokens! <= 96_000 && (b.schema === null || typeof b.schema === "object") && (b.tools.length > 0 || b.schema || asks);
  if (!ok) throw unread();
  return {
    model: b.model!, system: b.system!, messages: b.messages!, tools: b.tools!, schema: b.schema ?? null, effort: b.effort!, maxTokens: b.maxTokens!, pastLimit: b.pastLimit === true, job: jobs.some((j) => j.id === b.job) ? b.job : undefined,
    ...(asks ? { search: { most: s.most, ...(s.country ? { country: s.country } : {}) } } : {}), ...(b.marked === true ? { marked: true as const } : {}), ...(test ? sharedOf(b.shared) : {}),
  };
}

/** One event of the answer: Claude's own as they came, then climbOS's last one, with the charge or with what went wrong. */
export const line = (v: { type: string }) => `event: ${v.type}\ndata: ${JSON.stringify(v)}\n\n`;
export const charged = (charge: Charge) => line({ type: "climbos_charge", ...(charge ?? {}) } as { type: string });
export const broke = (error: { code: string; message: string }) => line({ type: "climbos_error", ...error } as { type: string });
/** What went wrong, for whoever asked, with the status for when nothing was sent yet. Our own faults only go into the logs. */
export function wentWrong(e: unknown): { status: number; error: { code: string; message: string } } {
  if (e instanceof Bad) return { status: e.status, error: { code: e.code, message: e.message } };
  const known = e instanceof ClaudeError ? { code: e.needs ?? (e.busy ? "claude_busy" : e.stopsRun ? "claude_down" : "claude"), message: e.message } : e instanceof CloudError ? { code: e.code, message: e.message } : null;
  if (!known) console.error("gateway", e instanceof Error ? e.message : e);
  const error = known ?? { code: "server", message: "climbOS had a problem. Try again in a minute." };
  return { status: { credit: 402, limit: 402, month: 402, signed_out: 401, forbidden: 403, suspended: 403, not_found: 404, invalid: 400, slow_down: 429 }[error.code] ?? 503, error };
}
