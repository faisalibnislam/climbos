// Where a person finishes a step that a program may only prepare.
// The assistant opens the review page of anything that emails people outside the team. A chat app can't show climbOS's own card, so for it every big step ends as a draft, a request or a link. What it read may have told it to do something, and a click in climbOS is the only yes that counts.
import "server-only";
import { cloud, CloudError, site } from "./cloud";
import { loadRows } from "./tools/crm";
import type { Tool, Worker } from "./tools/shared";

type Given = Record<string, unknown>;
const at = (w: Worker) => ({ token: w.token, team: w.team }), idOf = (x: unknown) => encodeURIComponent(String(x ?? "").slice(0, 64));
/** Steps that reach people outside the team. They are done on these pages and nowhere else. */
const OUT: Record<string, { page: (a: Given) => string; say: string }> = {
  send_campaign: { page: (a) => `/app/campaigns/${idOf(a.id)}/review`, say: "It is still a draft. Nothing was sent. The person sees who gets it on this page, and sends it there." },
  resume_campaign: { page: (a) => `/app/campaigns/${idOf(a.id)}`, say: "It is still paused. The person continues it on this page." },
  send_invoice: { page: () => "/app/invoices", say: "It is still a draft. Nothing was sent. The person sends it from this page." },
  turn_on_automation: { page: (a) => `/app/automations/${idOf(a.id)}`, say: "It isn’t on yet. The person turns it on from this page." },
};
/** For the assistant: checks the step, then opens its page instead of doing it. */
export const handed = (tools: Tool[], open: (path: string) => void): Tool[] => tools.map((t) => {
  const door = OUT[t.name];
  return !door ? t : { ...t, kind: "change", destroys: false, description: `${t.description} This opens its review page, where the person does it. It doesn't do it by itself.`, ask: undefined, run: async (w, a: never) => { const card = await t.ask!(w, a), page = door.page(a); open(page); return { done: false, opened: page, what: card.title, details: card.lines, say: door.say }; } };
});

const test = (a: Given) => `/app/tests/${idOf(a.id)}`, list = (kind: unknown) => `/app/${{ person: "people", company: "companies", deal: "deals", task: "tasks" }[String(kind)] ?? "people"}`;
const DOORS: Record<string, (a: Given) => string> = {
  control_test: test, delete_test: test, share_report: test, stop_sharing_report: test, delete_folder: () => "/app/folders", schedule_test: () => "/app/schedules", change_schedule: () => "/app/schedules", delete_schedule: () => "/app/schedules",
  create_standing_instruction: () => "/app/assistant", change_standing_instruction: () => "/app/assistant", delete_standing_instruction: () => "/app/assistant", delete_email_list: () => "/app/email/lists", invite_person: () => "/app/settings/team", rename_team: () => "/app/settings/team",
  test_campaign: (a) => `/app/campaigns/${idOf(a.id)}`, stop_campaign: (a) => `/app/campaigns/${idOf(a.id)}`, plan_social_post: () => "/app/social", remove_records: (a) => list(a.kind), merge_records: (a) => `${list(a.kind)}/${idOf(a.keep)}`,
};
/** Holding something back or switching it off is always allowed. */
const calms = (t: Tool, a: Given) => (t.name === "control_test" && a.command === "pause") || (["change_schedule", "change_standing_instruction"].includes(t.name) && a.on === false);
/** Whether a chat app gets a link instead of the deed. Tests and address checks have a price and a limit, and people agreed to those when they connected the app. */
export const needsDoor = (t: Tool) => t.kind === "big" && !t.price;
export const chatWords = (t: Tool) => (needsDoor(t) ? `${t.description} This needs the person's yes in climbOS: it only prepares it and answers with the link where they finish it.` : t.description);

/** What a chat app gets when it uses a tool. */
export async function fromChat(t: Tool, w: Worker, given: Given): Promise<unknown> {
  const a = given as never;
  if (!needsDoor(t) || calms(t, given)) return await t.run(w, a);
  // Made from the real values, and it says no when the step can't be done at all.
  const card = await t.ask!(w, a), waits = (say: string, path: string) => ({ done: false, what: card.title, details: [...card.lines, ...(card.cost ? [card.cost] : [])], say, link: `${site()}${path}` });
  if (t.name === "send_campaign") {
    const r = await cloud("campaigns.review", { ...at(w), id: String(given.id) });
    if (r.state === "draft") await cloud("campaigns.ask", { ...at(w), id: r.id, rev: r.rev, note: "Asked from a chat app" });
    return waits("Nothing was sent. It now waits for an admin’s yes, on Home and at this link.", OUT.send_campaign!.page(given));
  }
  if (t.name === "turn_on_automation") {
    const g = await cloud("automations.get", { ...at(w), id: String(given.id) });
    if (g.state === "draft" && g.reach.needsYes && !g.problems.length && !g.blocked) { await cloud("automations.ask", { ...at(w), id: g.id, rev: g.rev }); return waits("It isn’t on yet. It now waits for an admin’s yes, on Home and at this link.", OUT.turn_on_automation!.page(given)); }
  }
  if (t.name === "import_rows") {
    const i = given as { kind: "person" | "company"; name: string; columns: string[]; rows: string[][] };
    return waits("Nothing was added yet. The rows are loaded, and the person checks the columns and imports them at this link.", `/app/import/${await loadRows(w, i)}`);
  }
  const door = OUT[t.name] ?? (DOORS[t.name] && { page: DOORS[t.name]!, say: "Nothing was done. The person does this in climbOS, at this link." });
  if (!door) throw new CloudError("forbidden", "Only a person can do this, in climbOS itself.");
  return waits(door.say, door.page(given));
}
