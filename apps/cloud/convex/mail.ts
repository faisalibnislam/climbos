import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, type MutationCtx } from "./_generated/server";
import { MINUTE } from "./lib";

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
    // Looked up each time it is sent, since the address may have stopped working or been removed in between.
    const team = m.team ? await ctx.db.get(m.team) : null, s = team && !team.deletedAt && team.branding?.on ? team.sender : undefined;
    return { ...m, own: team && s?.state === "working" ? { team: team._id, id: s.id, address: s.address } : null };
  },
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
    let response = await post(m, from(m.name, m.own?.address), m.own ? `${id}-own` : id);
    // Refused from the team's own address, it goes from ours, so that it always arrives. A 409 means Resend has it already.
    if (m.own && response && response.status >= 400 && response.status < 500 && response.status !== 409 && response.status !== 429) {
      const { status } = response, words = await response.text().catch(() => ""), { team, id: domain } = m.own;
      console.error("a team's own address was refused", status);
      response = await post(m, from(m.name), id);
      const unverified = status === 403 && /not verified/i.test(words);
      if (unverified || status === 401 || status === 403) await ctx.runMutation(internal.senders.refused, { team, id: domain, unverified });
    }
    const temporary = !response || response.status === 429 || response.status >= 500;
    if (temporary && m.tries < 4) return void (await ctx.scheduler.runAfter(2 ** m.tries * 5000, internal.mail.deliver, { id }));
    if (!response?.ok) console.error("email not sent", response?.status); // never the address or the text
    await ctx.runMutation(internal.mail.done, { id });
  },
});

export const CODE_LIFE = 10 * MINUTE;
