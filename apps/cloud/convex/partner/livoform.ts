// Livoform's API v2, as its convex/apiV2.ts, model/responseJson.ts and connections.ts work. A key sees one account's own forms.
import { ask, list, obj, PartnerError, str, web, when, type Door, type Json } from "./http";

export type Question = { id: string; key: string | null; type: string; title: string; options: string[] };
export type Form = { id: string; title: string; status: string; link?: string; answers: number };
export type Reply = { id: string | null; key: string | null; question: string; value: string | string[]; file?: string };
export type Answer = { id: string; at: number; name: string; email: string; list: Reply[]; link?: string; /** Read from the API. A webhook leaves out which question each answer belongs to. */ whole: boolean; /** Long texts were shortened. */ cut?: boolean };

const go = (d: Door, path: string, o?: Parameters<typeof ask>[3]) => ask("livoform", d, `/api/v2${path}`, o), at = encodeURIComponent;
const form = (f: Json): Form => ({ id: str(f.id, 64), title: str(f.title, 200) || "Untitled form", status: str(f.status, 20), link: web(f.url), answers: Number(f.completed) || 0 });

/** Fails when the key can't read answers, so a connection never looks fine and stays empty. */
export async function check(d: Door) { const me = await go(d, "/me"); await go(d, "/hooks"); return { name: str(me.name, 100) || str(me.email, 200) || "Livoform" }; }
export const forms = async (d: Door) => list((await go(d, "/forms")).data).map(form);
export async function open(d: Door, id: string) {
  const f = await go(d, `/forms/${at(id)}`);
  return { ...form(f), questions: list(f.questions).slice(0, 300).map((q): Question => ({ id: str(q.id, 64), key: str(q.key, 100) || null, type: str(q.type, 40), title: str(q.title, 500), options: q.type === "yes-no" ? ["Yes", "No"] : Array.isArray(q.options) ? q.options.map((o) => str(o, 300)).slice(0, 100) : [] })) };
}
/** Newest first. `since` counts by when it was sent in. */
export async function answers(d: Door, id: string, o: { since: number; cursor?: string }) {
  const q = new URLSearchParams({ complete: "true", limit: "50", since: new Date(o.since).toISOString(), ...(o.cursor ? { cursor: o.cursor } : {}) }), r = await go(d, `/forms/${at(id)}/responses?${q}`);
  return { items: list(r.data).map(answer), next: str(r.next, 5000) || null };
}
export const one = async (d: Door, id: string) => answer(await go(d, `/responses/${at(id)}`));

/** One webhook per form, with a secret of its own. */
export async function listen(d: Door, id: string, url: string) {
  const r = await go(d, "/hooks", { method: "POST", body: { formIds: [id], url, events: ["response.created", "response.updated", "response.deleted"], label: "climbOS" } });
  if (!str(r.id) || !str(r.secret)) throw new PartnerError("server", "Livoform didn’t say how it signs its messages.");
  return { hook: str(r.id, 64), secret: str(r.secret, 200) };
}
export async function hush(d: Door, hook: string) { await go(d, `/hooks/${at(hook)}`, { method: "DELETE" }).catch((e) => { if (!(e instanceof PartnerError) || e.code !== "missing") throw e; }); }
/** The webhooks that still work. */
export const hooks = async (d: Door) => list((await go(d, "/hooks")).data).filter((h) => h.enabled !== false).map((h) => str(h.id, 64));

/** At most 60,000 characters of answers. The whole text stays in Livoform. */
function short(l: Reply[]) {
  const most = Math.max(200, Math.floor(60_000 / Math.max(l.length, 1)));
  let cut = false;
  const trim = (s: string, n: number) => { if (s.length > n) cut = true; return s.slice(0, n); };
  const out = l.map((r) => ({ ...r, value: Array.isArray(r.value) ? r.value.slice(0, 100).map((v) => trim(v, Math.floor(most / Math.min(Math.max((r.value as string[]).length, 1), 100)))) : trim(r.value, most) }));
  return { list: out, ...(cut ? { cut } : {}) };
}
function answer(r: Json): Answer {
  const who = obj(r.respondent);
  return {
    id: str(r.id, 64), at: when(r.submittedAt) ?? Date.now(), name: str(who.name, 200), email: str(who.email, 254), link: web(r.viewUrl), whole: true,
    ...short(list(r.answers).slice(0, 300).map((a) => ({ id: str(a.questionId, 64) || null, key: str(a.key, 100) || null, question: str(a.question, 500), value: Array.isArray(a.value) ? a.value.map((v) => str(v, 60_000)) : str(a.value, 60_000), ...(web(a.fileUrl) ? { file: web(a.fileUrl) } : {}) }))),
  };
}
export type Heard = { what: "test" } | { what: "gone"; form: string; id: string } | { what: "new" | "changed"; form: string; answer: Answer };
/** What a webhook says, or null when it makes no sense. */
export function heard(body: Json): Heard | null {
  const form = str(obj(body.form).id, 64), r = obj(body.response), id = str(r.id, 64), what = str(body.event, 40);
  if (what === "response.test") return { what: "test" };
  if (!form || !id) return null;
  if (what === "response.deleted") return { what: "gone", form, id };
  if (what !== "response.created" && what !== "response.updated") return null;
  return { what: what === "response.created" ? "new" : "changed", form, answer: { ...answer(r), whole: false } };
}
