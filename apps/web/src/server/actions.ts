// Everything a signed-in browser may ask for. The Mac app shows the same pages, so it asks in the same way. `direct` goes straight to the backend, which checks who is asking.
// `custom` needs work here first: a cookie, a check, a picture or another service.
import "server-only";
import { createHmac, randomUUID } from "node:crypto";
import { promises as dns } from "node:dns";
import sharp from "sharp";
import type { Args, Result } from "@climbos/cloud/client";
import { estimateTranslation, fixTask, fixTitle, hostOf, isComplete, withFaces, type Persona, type Run } from "@climbos/engine";
import { z } from "zod";
import { step, type Told } from "./assistant";
import { crmCustom, crmDirect } from "./actions/crm";
import { formsCustom, formsDirect } from "./actions/forms";
import { campaignsCustom, campaignsDirect } from "./actions/campaigns";
import { automationsCustom, automationsDirect } from "./actions/automations";
import { trafficCustom, trafficDirect } from "./actions/traffic";
import { partnersCustom, partnersDirect } from "./actions/partners";
import { homeCustom, homeDirect } from "./actions/home";
import { signedIn, type Ask, type Team } from "./actions/shared";
import { cloud, CloudError, env, site } from "./cloud";
import { checkPrice, measure, plan, priceOf } from "./growth";
import { answerOf, translateAll, writePeople } from "./people";
import { textsOf } from "./report";
import { deviceName, forget, ipOf, isMacApp, keep } from "./session";
import { assemble, people, prepare, retest, startTest, type StartInput } from "./tests";
import { type Act, actIn, closeWindow, keepWindow, lookAt, openWindow } from "./window";

export const direct = [
  ...crmDirect, ...formsDirect, ...campaignsDirect, ...automationsDirect, ...trafficDirect, ...partnersDirect, ...homeDirect,
  "auth.changePassword", "auth.beginTotp", "auth.confirmTotp", "auth.checkSecond", "auth.renewRecovery", "auth.me", "auth.seen", "auth.sessions", "auth.endSession", "auth.rename", "auth.chooseTeam",
  "teams.create", "teams.get", "teams.rename", "teams.setDefaults", "teams.invite", "teams.cancelInvite", "teams.answerInvite", "teams.setRole", "teams.remove", "teams.handOver", "teams.destroy",
  "teams.setBranding", "teams.setDomain", "teams.history", "credits.history", "credits.balance", "credits.checkout",
  "runs.list", "runs.get", "runs.pair", "runs.file", "runs.control", "runs.remove", "runs.sets",
  "folders.list", "folders.save", "folders.remove", "folders.sendReport", "schedules.list", "schedules.change", "schedules.remove", "topUp.set", "topUp.stop", "topUp.again",
  "emails.lists", "emails.get", "emails.rows", "emails.control", "emails.remove",
  "growth.list", "growth.decide", "growth.make", "standing.list", "standing.create", "standing.change", "standing.remove",
  "problems.list", "problems.mark", "afterwards.questions", "afterwards.languages", "fixes.connect", "fixes.disconnect", "fixes.of",
  "signIns.list", "signIns.remove", "shares.create", "shares.remove", "shares.of", "keys.create", "keys.remove", "keys.list", "keys.client", "keys.approve", "keys.disconnect", "hooks.add", "hooks.remove", "hooks.list",
  "models.get", "models.set", "models.account", "models.removeKey", "models.setMonthLimit", "admin.payFor", "models.setForTeam", "admin.overview", "admin.search", "admin.allowCustomKey", "admin.allowFixes", "admin.grant", "admin.suspend", "admin.resetSecond",
] as const;
export type Direct = (typeof direct)[number];


/** What to put in DNS so the address is known to be theirs. */
const proof = (team: string, host: string) => `climbos-${createHmac("sha256", env("WEB_SECRET")).update(`domain:${team}:${host}`).digest("hex").slice(0, 32)}`;
const CNAME = "cname.vercel-dns.com";
const lookup = async <T>(answer: Promise<T[]>) => await answer.catch(() => [] as T[]);

/** Tells Vercel to answer for the address. Adding one it already has is fine. */
async function serveDomain(host: string) {
  const { VERCEL_TOKEN: token, VERCEL_PROJECT: project, VERCEL_TEAM: team } = process.env;
  if (!token || !project) return false;
  const r = await fetch(`https://api.vercel.com/v10/projects/${encodeURIComponent(project)}/domains${team ? `?teamId=${encodeURIComponent(team)}` : ""}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ name: host }), signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  return r !== null && (r.ok || r.status === 409);
}

const from = (a: Ask) => ({ ip: ipOf(a.request.headers), client: isMacApp(a.request.headers) ? ("mac" as const) : ("web" as const), device: deviceName(a.request.headers.get("user-agent") ?? "") });
/** Keeps the session in a cookie. The page only hears which step comes next. */
async function opened(a: Ask, r: Result<"web", "auth.enter">) {
  if (!r.ok) return r;
  await keep(r.token, isMacApp(a.request.headers) ? 180 : 30);
  return { ok: true as const, stage: r.stage };
}
/** Asks Anthropic whether the key works, which is free. */
async function works(key: string) {
  if (!/^sk-ant-[\w-]{20,200}$/.test(key)) throw new CloudError("invalid", "That isn’t an Anthropic API key.");
  const r = await fetch("https://api.anthropic.com/v1/models?limit=1", { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!r) throw new CloudError("offline", "Anthropic couldn’t be reached. Try again in a minute.");
  if (r.status === 401 || r.status === 403) throw new CloudError("invalid", "Anthropic doesn’t accept this key.");
}

export const custom = {
  ...crmCustom, ...formsCustom, ...campaignsCustom, ...automationsCustom, ...trafficCustom, ...partnersCustom, ...homeCustom,
  "auth.start": async (a: Ask, p: { email: string }) => { await cloud("auth.start", { email: String(p.email), ip: ipOf(a.request.headers) }); },
  "auth.enter": async (a: Ask, p: { email: string; password: string }) => await opened(a, await cloud("auth.enter", { email: String(p.email), password: String(p.password), ...from(a) })),
  "auth.choose": async (a: Ask, p: { email: string; code: string; password: string }) => await opened(a, await cloud("auth.choose", { email: String(p.email), code: String(p.code), password: String(p.password), ...from(a) })),
  "auth.signOut": async (a: Ask, _: object) => {
    if (a.token) await cloud("auth.signOut", { token: a.token });
    await forget();
  },
  "auth.deleteAccount": async (a: Ask, _: object) => { await cloud("auth.deleteAccount", { token: signedIn(a) }); await forget(); },

  "tests.start": async (a: Ask, p: StartInput & { team: Team; signedIn?: boolean; /** "mac" plays it in the Mac app, with `chat` by a chat app on that Mac. The backend lets only staff do that. */ place?: "cloud" | "mac"; chat?: string }) => {
    const token = signedIn(a), start = await cloud("teams.get", { token, team: p.team });
    const mac = p.place === "mac", chat = mac && p.chat ? String(p.chat).slice(0, 40) : undefined;
    return await startTest({ token, team: p.team, source: chat ? "chat" : mac ? "mac" : "web", place: mac ? "mac" : "cloud", chat, signedIn: p.signedIn === true }, p, start);
  },
  /** The same choices as a test, started by the clock or by an update. */
  "schedules.create": async (a: Ask, p: StartInput & { team: Team; signedIn?: boolean; every: "week" | "month" | "update"; firstAt: number; drop: number }) => {
    const token = signedIn(a), who = { token, team: p.team, signedIn: p.signedIn === true }, { setup, limit, kind, folder, other } = await prepare(who, p, await cloud("teams.get", { token, team: p.team }));
    if (other) throw new CloudError("invalid", "A comparison can’t be scheduled. Schedule a test of your own website.");
    return await cloud("schedules.create", { ...who, url: setup.url, host: hostOf(setup.url), setup: JSON.stringify(setup), visitors: setup.personas.length, limit, kind, folder, every: p.every, firstAt: Number(p.firstAt), drop: Number(p.drop) });
  },
  "tests.retest": async (a: Ask, p: { team: Team; uuid: string; finding: string }) => await retest({ token: signedIn(a), team: p.team, source: "web" }, String(p.uuid), String(p.finding)),
  "visitor.ask": async (a: Ask, p: { team: Team; uuid: string; visit: string; question: string }) => {
    const token = signedIn(a), which = { token, team: p.team, uuid: String(p.uuid) }, question = z.string().trim().min(1, "Type a question.").max(500, "Keep the question under 500 characters.").safeParse(p.question);
    if (!question.success) throw new CloudError("invalid", question.error.issues[0]!.message);
    const [stored, before, { use }] = await Promise.all([cloud("runs.get", which), cloud("afterwards.questions", which), cloud("teams.get", { token, team: p.team })]), run = assemble(stored), visit = run.visits.find((v) => v.id === p.visit);
    if (!visit || !isComplete(visit)) throw new CloudError("invalid", "This visitor didn’t finish the visit, so there is nobody to ask.");
    const answer = await answerOf(token, p.team, use.questions, run, visit, before.filter((q) => q.visit === visit.id), question.data, a.request.signal);
    await cloud("afterwards.answered", { ...which, visit: visit.id, question: question.data, answer });
    return answer;
  },
  /** Without `go`: what the translation would cost, in dollars of credit. */
  "report.translate": async (a: Ask, p: { team: Team; uuid: string; language: string; go: boolean }) => {
    const token = signedIn(a), which = { token, team: p.team, uuid: String(p.uuid) }, language = String(p.language), { known, missing } = await textsOf({ token, team: p.team }, which.uuid, language);
    if (!missing.length) return { ready: true, cost: 0 };
    const t = await cloud("teams.get", { token, team: p.team });
    if (!p.go) return { ready: false, cost: estimateTranslation(missing, t.use.translate) * (t.pays === "credit" ? 1.5 : 1) };
    await translateAll(token, p.team, t.use.translate, missing, language, a.request.signal, async (words) => { await cloud("afterwards.keep", { ...which, key: `language:${language}`, body: JSON.stringify({ ...known, ...words }) }); });
    return { ready: true, cost: 0 };
  },
  "fixes.send": async (a: Ask, p: { team: Team; uuid: string; finding: string; tracker: string }) => {
    const token = signedIn(a), which = { token, team: p.team, uuid: String(p.uuid) }, run = assemble(await cloud("runs.get", which)), finding = run.analysis?.findings.find((f) => f.id === p.finding);
    if (!finding) throw new CloudError("not_found", "That finding doesn’t exist.");
    return await cloud("fixes.send", { ...which, finding: finding.id, tracker: p.tracker as Args<"web", "fixes.send">["tracker"], title: fixTitle(finding), markdown: fixTask(run, finding, `${site()}/app/tests/${which.uuid}?tab=findings`) });
  },
  /** Without `go`: what it would cost, in dollars of credit, or null when there is nothing to go on. An empty host is everything. */
  "growth.plan": async (a: Ask, p: { team: Team; host: string; go: boolean }) => {
    const w = { token: signedIn(a), team: p.team, source: "web" as const }, host = String(p.host);
    if (p.go) { await plan(w, host, a.request.signal); return { cost: 0 }; }
    return { cost: await priceOf(w, host, (await cloud("teams.get", { token: w.token, team: p.team })).pays === "credit" ? 1.5 : 1) };
  },
  "growth.measure": async (a: Ask, p: { team: Team; id: string; go: boolean }) => {
    const w = { token: signedIn(a), team: p.team, source: "web" as const }, id = String(p.id);
    if (p.go) return { uuid: (await measure(w, id)).uuid, visitors: 0, cost: 0, limit: 0 };
    const { visitors, cost, limit } = await checkPrice(w, id, (await cloud("teams.get", { token: w.token, team: p.team })).pays === "credit" ? 1.5 : 1);
    return { uuid: null, visitors, cost, limit };
  },
  "assistant.step": async (a: Ask, p: Told) => await step(signedIn(a), p, a.request.signal),
  "window.open": async (a: Ask, p: { team: Team; url: string }) => await openWindow(signedIn(a), p.team, String(p.url)),
  "window.act": async (a: Ask, p: { id: string; acts: Act[] }) => await actIn(signedIn(a), String(p.id), p.acts),
  "window.look": async (a: Ask, p: { id: string; seen: string }) => await lookAt(signedIn(a), String(p.id), String(p.seen)),
  "window.close": async (a: Ask, p: { id: string }) => await closeWindow(signedIn(a), String(p.id)),
  "window.keep": async (a: Ask, p: { team: Team; id: string; url: string }) => await keepWindow(signedIn(a), p.team, String(p.id), String(p.url)),
  /** Hands a test to the Mac app, with the address it sends requests to Claude. From here on the test's lease is all it needs. */
  "runs.take": async (a: Ask, p: { team: Team; uuid: string }) => ({ test: await cloud("runs.take", { token: signedIn(a), team: p.team, uuid: String(p.uuid) }), gateway: env("RUNNER_URL") }),

  "emails.start": async (a: Ask, p: { team: Team; name: string; single: boolean; addresses: string[] }) => {
    if (!Array.isArray(p.addresses)) throw new CloudError("invalid", "Add at least one email address.");
    return await cloud("emails.create", { token: signedIn(a), team: p.team, uuid: randomUUID(), source: "web", name: String(p.name), single: p.single === true, addresses: p.addresses.map(String) });
  },

  "people.write": async (a: Ask, p: { team: Team; audience: string; count: number }) => {
    const token = signedIn(a), audience = z.string().trim().min(1).max(2000).parse(p.audience), count = z.number().int().min(1).max(25).parse(p.count);
    const { use } = await cloud("teams.get", { token, team: p.team });
    return await writePeople(token, p.team, audience, count, use.people, a.request.signal);
  },
  "people.save": async (a: Ask, p: { team: Team; id: string; name: string; people: Persona[] | null }) => {
    const list = p.people === null ? null : withFaces(people.parse(p.people) as Persona[]);
    await cloud("runs.saveSet", { token: signedIn(a), team: p.team, id: p.id, name: p.name, people: list && JSON.stringify(list), count: list?.length ?? 0 });
  },

  /** The team's own key, kept sealed. */
  "key.save": async (a: Ask, p: { team: Team; key: string | null }) => {
    const token = signedIn(a), key = p.key === null ? null : String(p.key).trim();
    if (key !== null) {
      if (!(await cloud("teams.get", { token, team: p.team })).customKey.allowed) throw new CloudError("forbidden", "This team uses climbOS credits.");
      await works(key);
    }
    await cloud("teams.setCustomKey", { token, team: p.team, key });
  },
  /** climbOS's own key, which pays for everyone else. Staff only. */
  "models.saveKey": async (a: Ask, p: { key: string }) => {
    const token = signedIn(a), key = String(p.key).trim();
    await cloud("models.account", { token });
    await works(key);
    await cloud("models.setKey", { token, key });
  },

  "logo.save": async (a: Ask, p: { team: Team; /** Base64. */ picture: string | null }) => {
    const token = signedIn(a), { team } = p;
    if (p.picture === null) { await cloud("teams.setLogo", { token, team, logo: null }); return; }
    const raw = Buffer.from(String(p.picture), "base64");
    if (raw.length > 4_000_000) throw new CloudError("invalid", "Use a picture under 4 MB.");
    const url = await cloud("teams.logoUploadUrl", { token, team });
    // Drawn again from its pixels, so nothing else in the file is kept.
    const png = await (async () => {
      const image = sharp(raw, { limitInputPixels: 40_000_000 }), { format } = await image.metadata();
      if (!["png", "jpeg", "webp"].includes(format)) throw new Error("format");
      return await image.rotate().resize({ width: 800, height: 320, fit: "inside", withoutEnlargement: true }).png().toBuffer();
    })().catch(() => { throw new CloudError("invalid", "Use a PNG, JPEG or WebP picture."); });
    const sent = await fetch(url, { method: "POST", headers: { "content-type": "image/png" }, body: new Uint8Array(png) });
    if (!sent.ok) throw new CloudError("server", "The logo couldn’t be saved. Try again.");
    await cloud("teams.setLogo", { token, team, logo: ((await sent.json()) as { storageId: NonNullable<Args<"web", "teams.setLogo">["logo"]> }).storageId });
  },

  "domain.records": async (a: Ask, p: { team: Team }) => {
    const { domain } = await cloud("teams.get", { token: signedIn(a), team: p.team });
    return domain && [{ type: "CNAME", name: domain.host, value: CNAME }, { type: "TXT", name: `_climbos.${domain.host}`, value: proof(p.team, domain.host) }];
  },
  "domain.check": async (a: Ask, p: { team: Team }) => {
    const token = signedIn(a), { domain } = await cloud("teams.get", { token, team: p.team });
    if (!domain) throw new CloudError("invalid", "Add an address first.");
    const [txt, cname] = await Promise.all([lookup(dns.resolveTxt(`_climbos.${domain.host}`)), lookup(dns.resolveCname(domain.host))]);
    const owned = txt.some((t) => t.join("") === proof(p.team, domain.host)), pointed = cname.some((c) => c.toLowerCase().replace(/\.$/, "").endsWith("vercel-dns.com"));
    const served = owned && pointed && (await serveDomain(domain.host));
    await cloud("teams.markDomain", { token, team: p.team, host: domain.host, verified: served });
    return {
      verified: served,
      problem: served ? null : !owned ? "The TXT record isn’t there yet. DNS changes can take an hour." : !pointed ? "The CNAME record isn’t there yet. DNS changes can take an hour." : "The records are right, but the address couldn’t be switched on. Contact climbOS support.",
    };
  },
};

type Custom = typeof custom;
type Asked<F extends Direct> = Args<"web", F> extends { token: string } ? Omit<Args<"web", F>, "token"> : never;
/** What each call takes and answers, for the browser. */
export type Calls = { [F in Direct]: { args: Asked<F>; result: Result<"web", F> } } & { [F in keyof Custom]: { args: Parameters<Custom[F]>[1]; result: Awaited<ReturnType<Custom[F]>> } };

export async function perform(a: Ask, fn: string, args: Record<string, unknown>) {
  if (Object.hasOwn(custom, fn)) return await (custom[fn as keyof Custom] as (a: Ask, p: object) => Promise<unknown>)(a, args);
  if ((direct as readonly string[]).includes(fn)) return await cloud(fn as Direct, { ...args, token: signedIn(a) } as never);
  throw new CloudError("unknown", "Unknown function");
}
