// The public API: https://climbos.app/api/v1. Documented at /docs.
import { ZodError } from "zod";
import * as api from "@/server/api";
import { CloudError } from "@/server/cloud";
import { exportHtml, exportPair, pdfOf, reportResponse } from "@/server/report";
import { readable } from "@/server/tests";
import { lost } from "@/server/lost";
import * as intake from "@/server/intake";
import * as critics from "@/server/critics-api";
import { exportReview } from "@/server/critics";
import * as works from "@/server/works-api";
import { exportWork } from "@/server/works";

/** The critics and the desk tools go on after the answer, within the same time. */
export const maxDuration = 300;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const nothing = (): never => { throw new CloudError("not_found", "Nothing here. See https://climbos.app/docs."); };
/** The body as named fields. `none`: it may be left out. */
async function bodyOf(request: Request, none = false): Promise<Record<string, unknown>> {
  const said = (await request.text()).trim(), body: unknown = none && !said ? {} : JSON.parse(said);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new CloudError("invalid", "Send a JSON object.");
  return body as Record<string, unknown>;
}
const COMMANDS = ["pause", "resume", "finish", "cancel"] as const;

async function answer(request: Request, path: string[]): Promise<Response> {
  const token = await api.signedIn(request), who = { token, source: "api" as const }, q = new URL(request.url).searchParams, [kind, id, action] = path, m = request.method;
  if (path.length > 3) nothing();
  if (kind === "tests" && !id) {
    if (m === "GET") {
      const limit = Math.min(100, Math.max(1, Number(q.get("limit")) || 20)), before = q.get("before") ? Date.parse(q.get("before")!) : undefined;
      if (Number.isNaN(before)) throw new CloudError("invalid", "before: use a date such as 2026-12-31T00:00:00Z.");
      const finishedSince = q.get("finished_since") ? Date.parse(q.get("finished_since")!) : undefined;
      if (Number.isNaN(finishedSince)) throw new CloudError("invalid", "finished_since: use a date such as 2026-12-31T00:00:00Z.");
      const data = await api.list(who, { limit, before, finishedSince }), last = data.length === limit ? data.at(-1)! : null;
      return json({ data, next_before: last && (finishedSince === undefined ? last.created_at : last.finished_at) });
    }
    if (m === "POST") {
      const b = await bodyOf(request);
      const input = { url: b.url, project: b.project, subject: b.subject, versions: b.versions, mode: b.mode, task: b.task, devices: b.devices, set: b.visitor_set, count: b.visitors, spendLimit: api.limitFrom(b), visitorModel: b.visitor_model, reportModel: b.report_model, parallel: b.parallel, quick: b.quick_check, goal: b.goal, condition: b.trial_condition, ownLanguage: b.own_language, translated: b.translated, panel: b.panel, landing: b.landing_page, estimateOnly: b.estimate_only,
        other: b.compare_with === undefined ? undefined : { url: b.compare_with, relation: b.compare_as ?? "competitor" } } as api.ApiStart, made = await api.start(who, input, request.headers.get("idempotency-key") ?? undefined);
      return json(made, "started" in made ? 200 : 201);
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
      const b = await bodyOf(request);
      return json(await api.ask(who, id, String(b.visitor ?? ""), String(b.question ?? ""), request.signal), 201);
    }
    if (action === "retest" && m === "POST") return json(await api.retestFinding(who, id, String((await bodyOf(request)).finding ?? "")), 201);
    const command = COMMANDS.find((c) => c === action);
    if (command && m === "POST") {
      return json(await api.control(who, id, command, api.limitFrom(await bodyOf(request, true))));
    }
  }
  if (kind === "reviews" && !id) {
    if (m === "GET") return json({ data: await critics.list(who, { limit: Math.min(100, Math.max(1, Number(q.get("limit")) || 20)), project: q.get("project") ?? undefined }) });
    if (m === "POST") { const made = await critics.start(who, await bodyOf(request), request.headers.get("idempotency-key") ?? undefined); return json(made, "started" in made ? 200 : 202); }
  }
  if (kind === "reviews" && id && !action) {
    if (m === "GET") return json(await critics.get(who, id));
    if (m === "DELETE") { await critics.remove(who, id); return new Response(null, { status: 204 }); }
  }
  if (kind === "reviews" && id && action) {
    if (action === "retry" && m === "POST") return json(await critics.retry(who, id, (await bodyOf(request, true)).without_missing), 202);
    if (action === "questions" && m === "POST") return json(await critics.askAbout(who, id, await bodyOf(request), request.headers.get("idempotency-key") ?? undefined), 201);
    if (action === "marks" && m === "POST") return json(await critics.mark(who, id, await bodyOf(request)));
    if (action === "share" && m === "POST") return json(await critics.share(who, id));
    if (action === "share" && m === "DELETE") { await critics.unshare(who, id); return new Response(null, { status: 204 }); }
    if (action === "report" && m === "GET") {
      const format = q.get("format") ?? "html";
      if (format !== "html" && format !== "pdf") throw new CloudError("invalid", "format: use html or pdf.");
      const { html, title } = await exportReview({ token, team: null }, id, { pdf: format === "pdf" });
      return reportResponse(format === "pdf" ? await pdfOf(html) : html, title, format, "review");
    }
  }
  // What the desk tools make. Without a tool, GET /works is still the list of works prepared for tests, further down.
  if (kind === "works" && !id) {
    if (m === "GET" && q.has("tool")) return json({ data: await works.list(who, { tool: q.get("tool"), limit: Math.min(100, Math.max(1, Number(q.get("limit")) || 20)), project: q.get("project") ?? undefined }) });
    if (m === "POST") { const made = await works.start(who, await bodyOf(request), request.headers.get("idempotency-key") ?? undefined); return json(made, "started" in made ? 200 : 202); }
  }
  if (kind === "works" && id && !action) {
    if (m === "GET") return json(await works.get(who, id));
    if (m === "DELETE") { await works.remove(who, id); return new Response(null, { status: 204 }); }
  }
  if (kind === "works" && id && action) {
    if (action === "retry" && m === "POST") return json(await works.retry(who, id), 202);
    if (action === "share" && m === "POST") return json(await works.share(who, id));
    if (action === "share" && m === "DELETE") { await works.unshare(who, id); return new Response(null, { status: 204 }); }
    if (action === "report" && m === "GET") {
      const format = q.get("format") ?? "html";
      if (format !== "html" && format !== "pdf") throw new CloudError("invalid", "format: use html or pdf.");
      const { html, title, what } = await exportWork({ token, team: null }, id, { pdf: format === "pdf" });
      return reportResponse(format === "pdf" ? await pdfOf(html) : html, title, format, what);
    }
  }
  if (kind === "briefs" && !id && m === "GET") return json({ data: await critics.briefs(who) });
  if (kind === "briefs" && id && !action && m === "GET") return json(await critics.brief(who, id));
  if (kind === "briefs" && id && !action && m === "POST") return json(await critics.write(who, id, (await bodyOf(request)).parts));
  if (kind === "briefs" && id && action === "draft" && m === "POST") { const made = await critics.draft(who, id, (await bodyOf(request, true)).estimate_only); return json(made, "started" in made ? 200 : 202); }
  if (kind === "comparisons" && id && m === "GET") {
    if (!action) return json(await api.compare(who, id));
    if (action === "report") { const { html, host } = await exportPair({ token, team: null }, id), format = q.get("format") === "pdf" ? "pdf" : "html"; return reportResponse(format === "pdf" ? await pdfOf(html) : html, host, format); }
  }
  // Audit requests from another website. Their key, or the token of an app someone allowed, can do nothing else here.
  if (kind === "requests" && id === "options" && !action && m === "GET") return json(await intake.options(token, q.get("files") === "true"));
  if (kind === "requests" && id === "files" && !action) return m === "POST" ? json(await intake.addFile(token, await bodyOf(request)), 201) : nothing();
  if (kind === "requests" && !id && m === "POST") return json(await intake.ask(token, await bodyOf(request), request.headers.get("idempotency-key") ?? undefined), 202);
  if (kind === "requests" && id === "webhook" && !action) {
    if (m === "POST") return json(await intake.setHook(token, await bodyOf(request)));
    if (m === "DELETE") { await intake.dropHook(token); return new Response(null, { status: 204 }); }
    nothing();
  }
  if (kind === "requests" && id && !action && m === "GET") return json(await intake.get(token, id));
  if (kind === "requests" && id && action === "report" && m === "GET") { const format = q.get("format") === "html" ? "html" : "pdf", r = await intake.report(token, id, format); return reportResponse(r.body, r.host, format); }
  if (kind === "problems" && !id && m === "GET") return json({ data: await api.problems(who, q.get("website") ?? undefined) });
  if (kind === "problems" && !id && m === "POST") {
    const b = await bodyOf(request);
    if (typeof b.fixed !== "boolean") throw new CloudError("invalid", "fixed: use true or false.");
    return json(await api.markProblem(who, String(b.id ?? ""), b.fixed));
  }
  if (path.length === 1 && m === "GET") {
    if (kind === "me") return json(await api.me(who));
    if (kind === "credit") return json(await api.balance(who));
    if (kind === "critics") return json({ data: await critics.critics(who) });
    if (kind === "works") return json({ data: await api.works(who) });
    if (kind === "visitor-sets") return json({ data: await api.sets(who) });
    if (kind === "branding") return json(await api.branding(who));
  }
  return nothing();
}
async function handle(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  try { return await answer(request, (await params).path); } catch (e) {
    const known = e instanceof CloudError ? e : e instanceof ZodError ? new CloudError("invalid", readable(e)) : e instanceof SyntaxError ? new CloudError("invalid", "The body isn’t valid JSON.") : null;
    if (!known) lost("api", e);
    const error = known ?? new CloudError("server", "climbOS had a problem. Try again in a minute."), status = api.statusOf(error);
    return json({ error: { code: error.code, message: error.message } }, status, status === 429 ? { "retry-after": "60" } : status === 401 ? { "www-authenticate": "Bearer" } : {});
  }
}
export { handle as GET, handle as POST, handle as DELETE };
