// Audits asked for on another website. The backend keeps the limits and says when one may start (apps/cloud/convex/intake.ts); here it is read, started as an ordinary test, and its PDF made.
import "server-only";
import type { Result } from "@climbos/cloud/client";
import { DOLLAR, inCredit } from "@climbos/cloud/money";
import { ASK_FILES, ASK_SIZE } from "@climbos/cloud/uploads";
import { estimateReportIn, hostOf, isPrivate, languages, webAddress, type SubjectType } from "@climbos/engine";
import { after } from "next/server";
import { z } from "zod";
import { ASKABLE, FILE_NEEDS, NEEDS } from "@/lib/ask-needs";
import { quickLimit } from "@/lib/doc-words";
import { usualReaders } from "@/lib/readers";
import { typeLook } from "@/lib/type-looks";
import { cloud, CloudError, env, site } from "./cloud";
import { lost } from "./lost";
import { exportHtml, pdfOf } from "./report";
import { readable, startTest, subjectInput, type StartInput } from "./tests";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
type Go = { pass: string; input: string };
/** A request's test as it is kept until it starts. `reportIn`: the language its report is wanted in. */
type Asked = StartInput & { reportIn?: string };
/**
 * What may be asked for: a form's address box or an AI chat starts here. With `files`, for who can send some, also what they can be used for and the types that
 * need one. Without it nobody is offered what they couldn't hand in, such as a chat that takes no files.
 */
export async function options(token: string, files = false) {
  const o = await cloud("intake.options", { token }), types = (files ? ASKABLE : (Object.keys(NEEDS) as SubjectType[])).filter((t) => !o.types.length || o.types.includes(t));
  const start = { confirm: "They get an email with a link, and it starts once they press it.", once: "It starts right away.", approve: "Someone at the company looks at it first." }[o.start];
  return {
    company: o.company,
    offers: types.map((t) => ({ type: t, name: typeLook(t).title, what: typeLook(t).note, needs: files ? [NEEDS[t], FILE_NEEDS[t]].filter(Boolean).join(" ") : NEEDS[t], ...(files && ASK_FILES[t] ? { files: { types: ASK_FILES[t].mimes, least: ASK_FILES[t].least, most: ASK_FILES[t].most, max_bytes: ASK_SIZE } } : {}) })),
    /** What a report can be in besides English. */ languages: languages.map((l) => ({ id: l.id, name: l.title })),
    ask_the_person_for: { email: "needed", ...Object.fromEntries((["name", "company", "phone"] as const).filter((k) => o.ask[k] !== "no").map((k) => [k, o.ask[k]])), may_test: "needed: they say that it is theirs, or that they may have it tested" },
    what_happens: `${start} ${o.run === "checks" ? "Technical checks take a minute or two." : "Technical checks come first, then simulated visitors try it, which takes 10 to 40 minutes."} The result comes by email.`,
    starts_now: o.room, /* The settings as they are stored, for the website's own program. The words above say the same to a chat. */ start: o.start, mails: o.mails, note: "The visitors are simulated. They are good at finding problems and don’t predict sales. Don’t promise results or name a price.",
  };
}
const body = z.object({
  type: z.string().max(40).optional(), url: z.string().trim().max(2000).optional(), subject: subjectInput.optional(),
  email: z.string().trim().max(254), name: z.string().max(200).optional(), company: z.string().max(200).optional(), phone: z.string().max(60).optional(),
  /** The person says that what is tested is theirs, or that they may have it tested. */ may_test: z.boolean(),
  /** What the report is wanted in: an id of `languages`. English without one. */ language: z.string().trim().max(40).optional(),
  /** The person's own network address, so one person can't ask for many. */ visitor_ip: z.string().max(64).optional(),
});
/** What setting a report's translation aside takes, where 1 is a hundred credits: rounded up to ten credits. */
const translation = (model: string) => Math.ceil(inCredit(estimateReportIn(model), 12) * 10) / 10;
const NO_LANGUAGE = `language: climbOS can’t write a report in that. Leave it out for English, or use one of ${languages.map((l) => l.id).join(", ")}.`;
/** An address the website sends one file to, before it names it in a request. The bytes never pass here: the backend takes and checks them itself (apps/cloud/convex/askFiles.ts). */
const fileInput = z.object({ name: z.string().trim().min(1).max(300), type: z.string().max(200).default(""), size: z.number().int().min(1), visitor_ip: z.string().max(64).optional() });
export async function addFile(token: string, given: unknown) {
  const found = fileInput.safeParse(given);
  if (!found.success) return bad(readable(found.error));
  const { name, type, size, visitor_ip: ip } = found.data, f = await cloud("askFiles.open", { token, name, mime: type, size, ip });
  return { id: f.id, upload_url: `${env("CLOUD_URL").replace(/\/+$/, "")}/files/${f.secret}`, method: "PUT", expires_at: new Date(f.until).toISOString(), next: "Send the file’s bytes to upload_url with PUT, once. Then name its id in subject.files, within a day." };
}
/** Checks a request and hands it in. One that may start now does so once this has answered. */
export async function ask(token: string, given: unknown, once?: string) {
  const found = body.safeParse(given);
  if (!found.success) return bad(readable(found.error));
  const i = found.data, o = await cloud("intake.options", { token }), type = (i.subject?.type ?? "website") as SubjectType, address = webAddress(i.url ?? "");
  if (i.type && i.type !== type) return bad(type === "website" ? `Send subject with what the ${i.type} audit needs, as the options say.` : "type and subject.type must be the same.");
  if (!i.may_test) return bad("Ask the person to say that this is theirs, or that they may have it tested.");
  if (!ASKABLE.includes(type)) return bad("This can’t be audited here. Ask for one of the types in the options.");
  if (type === "website" && !address) return bad("Ask the person for their website’s address.");
  if (address && isPrivate(address)) return bad("That address isn’t open to the internet.");
  // English is what every report is written in. Nothing is translated for it.
  const asked = i.language?.toLowerCase(), language = !asked || asked === "en" ? undefined : (languages.find((l) => l.id === asked)?.id ?? bad(NO_LANGUAGE));
  // Files go in by their own way, below: a request can name only what its own connection sent.
  const { files = [], ...subject } = i.subject ?? {};
  // An AI answer has no quick check. Everything else is short unless the team chose a full test.
  const quick = o.run !== "full" && type !== "aiAnswer", limit = /* 1 is a hundred credits */ quick ? quickLimit(type, i.subject?.fields?.form) : 20, total = limit + (language ? translation(o.translator) : 0);
  const input: Asked = { ...(type === "website" ? { url: address!, polite: true } : { project: `${o.company} audits`, subject: i.subject && { ...i.subject, ...subject, files: [] } }), mode: "motivation", set: o.set ?? usualReaders(type).set, ...(quick ? { quick: true } : { count: o.visitors ?? 10 }), spendLimit: total, ...(language ? { reportIn: language } : {}) };
  const got = await cloud("intake.add", { token, once, type, about: address && type === "website" ? hostOf(address) : (i.subject?.title?.trim() || typeLook(type).title), site: address ? hostOf(address) : undefined, input: JSON.stringify(input), most: total * DOLLAR, ...(language ? { language } : {}), ...(files.length ? { files } : {}), email: i.email, name: i.name, company: i.company, phone: i.phone, ip: i.visitor_ip });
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
  const { pass, uuid, language } = await cloud("intake.reading", { token, ref: id }), { html, host } = await exportHtml({ token: pass, team: null }, uuid, { pdf: format === "pdf", ...(language ? { language } : {}) });
  return { body: format === "pdf" ? await pdfOf(html) : html, host };
}
/** Starts a request's test after the answer has gone out, since opening an ad's page or writing its rivals can take half a minute. */
export function begin(go: Go) { after(() => start(go)); }
export async function start({ pass, input }: Go) {
  try {
    const who = { token: pass, team: null }, { reportIn, ...asked } = JSON.parse(input) as Asked, team = await cloud("models.ofTeam", who);
    // The report carries the team's name, so its sentences are translated with that name in them.
    const brand = reportIn ? await cloud("shares.brand", { ...who, report: true }) : null, language = reportIn && { language: reportIn, model: team.use.translate, brand: brand && { company: brand.company, color: brand.color, website: brand.website, footer: brand.footer } };
    const run = await startTest({ ...who, source: "api", ...(language ? { reportIn: language } : {}) }, asked, team);
    await cloud("intake.started", { pass, uuid: run.uuid });
  } catch (e) {
    if (!(e instanceof CloudError)) lost("audit request", e);
    await cloud("intake.broken", { pass, why: e instanceof CloudError ? e.message : "climbOS had a problem." }).catch((x: unknown) => lost("audit request", x));
  }
}
