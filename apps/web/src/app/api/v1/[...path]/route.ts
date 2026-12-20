// The public API: https://climbos.app/api/v1. Documented at /docs.
import { z, ZodError } from "zod";
import * as api from "@/server/api";
import { CloudError } from "@/server/cloud";
import { exportHtml, exportPair, pdfOf, reportResponse } from "@/server/report";
import { readable, type StartInput } from "@/server/tests";

export const maxDuration = 120;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const nothing = (): never => { throw new CloudError("not_found", "Nothing here. See https://climbos.app/docs."); };
const count = (v: string | null, most: number) => Math.min(most, Math.max(1, Math.floor(Number(v)) || 100));
const emailsBody = z.object({ name: z.string().max(120).optional(), emails: z.array(z.string().max(320), "emails: send a list of addresses.").min(1).max(10_000) }).strict();
const COMMANDS = ["pause", "resume", "finish", "cancel"] as const;

async function answer(request: Request, path: string[]): Promise<Response> {
  const token = await api.signedIn(request), who = { token, source: "api" as const }, q = new URL(request.url).searchParams, [kind, id, action] = path, m = request.method;
  if (path.length > 3) nothing();
  if (kind === "tests" && !id) {
    if (m === "GET") {
      const limit = Math.min(100, Math.max(1, Number(q.get("limit")) || 20)), before = q.get("before") ? Date.parse(q.get("before")!) : undefined;
      if (Number.isNaN(before)) throw new CloudError("invalid", "before: use a date such as 2026-12-31T00:00:00Z.");
      const data = await api.list(who, { limit, before });
      return json({ data, next_before: data.length === limit ? data.at(-1)!.created_at : null });
    }
    if (m === "POST") {
      const b = (await request.json()) as Record<string, unknown>;
      const input = { url: b.url, mode: b.mode, task: b.task, devices: b.devices, set: b.visitor_set, count: b.visitors, spendLimit: b.spend_limit_usd, visitorModel: b.visitor_model, reportModel: b.report_model, parallel: b.parallel, quick: b.quick_check, goal: b.goal, condition: b.trial_condition, ownLanguage: b.own_language, folder: b.folder,
        other: b.compare_with === undefined ? undefined : { url: b.compare_with, relation: b.compare_as ?? "competitor" } } as StartInput;
      return json(await api.start(who, input, request.headers.get("idempotency-key") ?? undefined), 201);
    }
  }
  if (kind === "tests" && id && !action) {
    if (m === "GET") return json(await api.get(who, id));
    if (m === "DELETE") { await api.remove(who, id); return new Response(null, { status: 204 }); }
  }
  if (kind === "tests" && id && action) {
    if (action === "report" && m === "GET") {
      const format = q.get("format") ?? "html";
      if (format !== "html" && format !== "pdf") throw new CloudError("invalid", "format: use html or pdf.");
      const { html, host } = await exportHtml({ token, team: null }, id, { pdf: format === "pdf", language: q.get("language") ?? undefined });
      return reportResponse(format === "pdf" ? await pdfOf(html) : html, host, format);
    }
    if (action === "share" && m === "POST") return json(await api.share(who, id));
    if (action === "share" && m === "DELETE") { await api.unshare(who, id); return new Response(null, { status: 204 }); }
    if (action === "questions" && m === "POST") {
      const b = (await request.json()) as { visitor?: unknown; question?: unknown };
      return json(await api.ask(who, id, String(b.visitor ?? ""), String(b.question ?? ""), request.signal), 201);
    }
    if (action === "retest" && m === "POST") return json(await api.retestFinding(who, id, String(((await request.json()) as { finding?: unknown }).finding ?? "")), 201);
    const command = COMMANDS.find((c) => c === action);
    if (command && m === "POST") {
      const body = (await request.text()).trim(), limit = body ? (JSON.parse(body) as { spend_limit_usd?: number }).spend_limit_usd : undefined;
      if (limit !== undefined && !(typeof limit === "number" && limit > 0 && limit <= 500)) throw new CloudError("invalid", "spend_limit_usd: use an amount up to 500.");
      return json(await api.control(who, id, command, limit));
    }
  }
  if (kind === "comparisons" && id && m === "GET") {
    if (!action) return json(await api.compare(who, id));
    if (action === "report") { const { html, host } = await exportPair({ token, team: null }, id), format = q.get("format") === "pdf" ? "pdf" : "html"; return reportResponse(format === "pdf" ? await pdfOf(html) : html, host, format); }
  }
  if (kind === "problems" && !id && m === "GET") return json({ data: await api.problems(who, q.get("website") ?? undefined) });
  if (kind === "problems" && !id && m === "POST") {
    const b = (await request.json()) as { id?: unknown; fixed?: unknown };
    if (typeof b.fixed !== "boolean") throw new CloudError("invalid", "fixed: use true or false.");
    return json(await api.markProblem(who, String(b.id ?? ""), b.fixed));
  }
  if (kind === "emails") {
    if (!id && m === "GET") return json({ data: await api.emailLists(who, count(q.get("limit"), 200)) });
    if (!id && m === "POST") {
      const b = emailsBody.parse(await request.json());
      return json(await api.checkEmails(who, b.name ?? "From the API", b.emails, request.headers.get("idempotency-key") ?? undefined), 201);
    }
    if (id === "check" && !action && m === "POST") return json(await api.checkEmail(who, z.object({ email: z.string().min(1).max(320) }).strict().parse(await request.json()).email));
    if (id && !action && m === "GET") return json(await api.emailList(who, id));
    if (id && !action && m === "DELETE") { await api.removeEmails(who, id); return new Response(null, { status: 204 }); }
    if (id && action === "results" && m === "GET") return json(await api.emailResults(who, id, { result: q.get("result") ?? undefined, cursor: q.get("cursor") ?? undefined, limit: count(q.get("limit"), 1000) }));
    if (id && (action === "stop" || action === "resume") && m === "POST") return json(await api.controlEmails(who, id, action));
  }
  if (path.length === 1 && m === "GET") {
    if (kind === "folders") return json({ data: await api.folders(who) });
    if (kind === "credit") return json(await api.balance(who));
    if (kind === "visitor-sets") return json({ data: await api.sets(who) });
    if (kind === "branding") return json(await api.branding(who));
  }
  return nothing();
}
async function handle(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  try { return await answer(request, (await params).path); } catch (e) {
    const known = e instanceof CloudError ? e : e instanceof ZodError ? new CloudError("invalid", readable(e)) : e instanceof SyntaxError ? new CloudError("invalid", "The body isn’t valid JSON.") : null;
    if (!known) console.error("api", e instanceof Error ? e.message : e);
    const error = known ?? new CloudError("server", "climbOS had a problem. Try again in a minute."), status = api.statusOf(error);
    return json({ error: { code: error.code, message: error.message } }, status, status === 429 ? { "retry-after": "60" } : status === 401 ? { "www-authenticate": "Bearer" } : {});
  }
}
export { handle as GET, handle as POST, handle as DELETE };
