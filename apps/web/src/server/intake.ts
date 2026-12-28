// Audits asked for on another website. The backend keeps the limits and says when one may start (apps/cloud/convex/intake.ts); here it is read, started as an ordinary test, and its PDF made.
import "server-only";
import { DOLLAR } from "@climbos/cloud/money";
import type { Result } from "@climbos/cloud/client";
import { hostOf, isPrivate, webAddress, type SubjectType } from "@climbos/engine";
import { after } from "next/server";
import { z } from "zod";
import { NEEDS } from "@/lib/ask-needs";
import { quickLimit } from "@/lib/doc-words";
import { usualReaders } from "@/lib/readers";
import { typeLook } from "@/lib/type-looks";
import { cloud, CloudError, site } from "./cloud";
import { lost } from "./lost";
import { exportHtml, pdfOf } from "./report";
import { readable, startTest, subjectInput, type StartInput } from "./tests";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
type Go = { pass: string; input: string };
/** What may be asked for: a form's address box or an AI chat starts here. */
export async function options(token: string) {
  const o = await cloud("intake.options", { token }), types = (Object.keys(NEEDS) as SubjectType[]).filter((t) => !o.types.length || o.types.includes(t));
  const start = { confirm: "They get an email with a link, and it starts once they press it.", once: "It starts right away.", approve: "Someone at the company looks at it first." }[o.start];
  return {
    company: o.company,
    offers: types.map((t) => ({ type: t, name: typeLook(t).title, what: typeLook(t).note, needs: NEEDS[t] })),
    ask_the_person_for: { email: "needed", ...Object.fromEntries((["name", "company", "phone"] as const).filter((k) => o.ask[k] !== "no").map((k) => [k, o.ask[k]])), may_test: "needed: they say that it is theirs, or that they may have it tested" },
    what_happens: `${start} ${o.run === "checks" ? "Technical checks take a minute or two." : "Technical checks come first, then simulated visitors try it, which takes 10 to 40 minutes."} The result comes by email.`,
    starts_now: o.room, /* The settings as they are stored, for the website's own program. The words above say the same to a chat. */ start: o.start, mails: o.mails, note: "The visitors are simulated. They are good at finding problems and don’t predict sales. Don’t promise results or name a price.",
  };
}
const body = z.object({
  type: z.string().max(40).optional(), url: z.string().trim().max(2000).optional(), subject: subjectInput.optional(),
  email: z.string().trim().max(254), name: z.string().max(200).optional(), company: z.string().max(200).optional(), phone: z.string().max(60).optional(),
  /** The person says that what is tested is theirs, or that they may have it tested. */ may_test: z.boolean(),
  /** The person's own network address, so one person can't ask for many. */ visitor_ip: z.string().max(64).optional(),
});
/** Checks a request and hands it in. One that may start now does so once this has answered. */
export async function ask(token: string, given: unknown, once?: string) {
  const found = body.safeParse(given);
  if (!found.success) return bad(readable(found.error));
  const i = found.data, o = await cloud("intake.options", { token }), type = (i.subject?.type ?? "website") as SubjectType, address = webAddress(i.url ?? "");
  if (i.type && i.type !== type) return bad(type === "website" ? `Send subject with what the ${i.type} audit needs, as the options say.` : "type and subject.type must be the same.");
  if (!i.may_test) return bad("Ask the person to say that this is theirs, or that they may have it tested.");
  if (!NEEDS[type]) return bad("This can’t be audited here. Ask for one of the types in the options.");
  if (type === "website" && !address) return bad("Ask the person for their website’s address.");
  if (address && isPrivate(address)) return bad("That address isn’t open to the internet.");
  // An AI answer has no quick check. Everything else is short unless the team chose a full test.
  const quick = o.run !== "full" && type !== "aiAnswer", limit = /* 1 is a hundred credits */ quick ? quickLimit(type, i.subject?.fields?.form) : 20;
  const input: StartInput = { ...(type === "website" ? { url: address!, polite: true } : { project: `${o.company} audits`, subject: i.subject }), mode: "motivation", set: o.set ?? usualReaders(type).set, ...(quick ? { quick: true } : { count: o.visitors ?? 10 }), spendLimit: limit };
  const got = await cloud("intake.add", { token, once, type, about: address && type === "website" ? hostOf(address) : (i.subject?.title?.trim() || typeLook(type).title), site: address ? hostOf(address) : undefined, input: JSON.stringify(input), most: limit * DOLLAR, email: i.email, name: i.name, company: i.company, phone: i.phone, ip: i.visitor_ip });
  if (got.go) begin(got.go);
  return shown(got.ask);
}
type Shown = Result<"web", "intake.get">;
const shown = ({ pdf, ...a }: Omit<Shown, "pdf"> & { pdf?: boolean }) => ({ ...a, pdf_url: pdf ? `${site()}/api/v1/requests/${a.id}/report?format=pdf` : null });
export const get = async (token: string, id: string) => shown(await cloud("intake.get", { token, ref: id }));
/** The one webhook of this connection. Setting it again replaces it. */
export const setHook = (token: string, b: Record<string, unknown>) => (typeof b.url === "string" ? cloud("intake.setHook", { token, url: b.url }) : bad("url: send the https address climbOS should call."));
export const dropHook = (token: string) => cloud("intake.dropHook", { token });
/** The finished report as a file, read with a pass for this one request. */
export async function report(token: string, id: string, format: "pdf" | "html") {
  const { pass, uuid } = await cloud("intake.reading", { token, ref: id }), { html, host } = await exportHtml({ token: pass, team: null }, uuid, { pdf: format === "pdf" });
  return { body: format === "pdf" ? await pdfOf(html) : html, host };
}
/** Starts a request's test after the answer has gone out, since opening an ad's page or writing its rivals can take half a minute. */
export function begin(go: Go) { after(() => start(go)); }
export async function start({ pass, input }: Go) {
  try {
    const who = { token: pass, team: null }, run = await startTest({ ...who, source: "api" }, JSON.parse(input) as StartInput, await cloud("models.ofTeam", who));
    await cloud("intake.started", { pass, uuid: run.uuid });
  } catch (e) {
    if (!(e instanceof CloudError)) lost("audit request", e);
    await cloud("intake.broken", { pass, why: e instanceof CloudError ? e.message : "climbOS had a problem." }).catch((x: unknown) => lost("audit request", x));
  }
}
