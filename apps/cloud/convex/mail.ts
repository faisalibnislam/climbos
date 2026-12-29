import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, type MutationCtx } from "./_generated/server";
import { MINUTE } from "./lib";
import { tried } from "./schema";

/** Queues an email. It is sent right after the mutation commits. Every one has a designed form (letters.ts) beside its plain words. */
export async function send(ctx: MutationCtx, to: string, subject: string, text: string, more: { html: string; name?: string; replyTo?: string; /** The team in whose name it is, for people outside climbOS. Never for what climbOS writes to its own users. */ team?: Id<"teams"> }) {
  const id = await ctx.db.insert("outbox", { to, subject, text, ...more, tries: 0, createdAt: Date.now() });
  // With MAIL=off (tests and local work) the message stays in the table to be read there.
  if (process.env.MAIL !== "off") await ctx.scheduler.runAfter(0, internal.mail.deliver, { id });
}

/** Our sending address, or a team's own, under the team's name when it has one. */
function from(name?: string, own?: string) {
  const ours = process.env.MAIL_FROM ?? "climbOS <hello@climbos.app>", address = /<([^>]+)>/.exec(ours)?.[1] ?? ours;
  return name ? `"${name.replace(/[^\p{L}\p{N} .&'-]/gu, "").trim().slice(0, 60) || "Report"}" <${own ?? address}>` : (own ?? ours);
}

export const take = internalMutation({
  args: { id: v.id("outbox") },
  handler: async (ctx, { id }) => {
    const m = await ctx.db.get(id);
    if (!m) return null;
    await ctx.db.patch(id, { tries: m.tries + 1 });
    // Looked up each time it is sent, since the address may have stopped working or been removed in between. But one that may have gone out is tried again from where it went.
    const team = m.team && !m.tried ? await ctx.db.get(m.team) : null, now = team && !team.deletedAt && team.branding?.on && team.sender?.state === "working" ? team.sender : null;
    return { ...m, own: m.tried === "ours" ? null : (m.tried ?? (now && { address: now.address, token: now.token })) };
  },
});
/** Tries it again after a pause that grows. `tried`: from where it may have gone out. */
export const later = internalMutation({
  args: { id: v.id("outbox"), tries: v.number(), tried: v.optional(tried) },
  handler: async (ctx, { id, tries, tried }) => { if (!(await ctx.db.get(id))) return; await ctx.db.patch(id, { tried }); await ctx.scheduler.runAfter(2 ** tries * 5000, internal.mail.deliver, { id }); },
});
export const done = internalMutation({ args: { id: v.id("outbox") }, handler: async (ctx, { id }) => { if (await ctx.db.get(id)) await ctx.db.delete(id); } });

const post = (m: Doc<"outbox">, sender: string, key: string) => fetch("https://api.resend.com/emails", {
  method: "POST",
  headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json", "idempotency-key": key },
  body: JSON.stringify({ from: sender, to: [m.to], subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}), ...(m.replyTo ? { reply_to: m.replyTo } : {}) }),
}).catch(() => null);

export const deliver = internalAction({
  args: { id: v.id("outbox") },
  handler: async (ctx, { id }) => {
    const m = await ctx.runMutation(internal.mail.take, { id });
    if (!m) return;
    let own = m.own, went = m.tried, response = await post(m, from(m.name, own?.address), own ? `${id}-own` : id);
    // Refused from the team's own address, it goes from ours, so that it always arrives. A 409 means Resend has it already.
    if (own && response && response.status >= 400 && response.status < 500 && response.status !== 409 && response.status !== 429) {
      const { status } = response, { token } = own, words = await response.text().catch(() => ""), unverified = status === 403 && /not verified/i.test(words);
      console.error("a team's own address was refused", status);
      own = null; went = "ours";
      response = await post(m, from(m.name), id);
      if (m.team && (unverified || status === 401 || status === 403)) await ctx.runMutation(internal.senders.refused, { team: m.team, token, unverified });
    }
    // Without an answer, or with one of a server in trouble, Resend may have taken it.
    if (!response || response.status >= 500) went = own ?? "ours";
    const temporary = !response || response.status === 429 || response.status >= 500;
    if (temporary && m.tries < 4) return void (await ctx.runMutation(internal.mail.later, { id, tries: m.tries, tried: went }));
    if (!response?.ok) console.error("email not sent", response?.status); // never the address or the text
    await ctx.runMutation(internal.mail.done, { id });
  },
});

export const CODE_LIFE = 10 * MINUTE;
