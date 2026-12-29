import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, type MutationCtx } from "./_generated/server";
import { MINUTE } from "./lib";

/** Queues an email. It is sent right after the mutation commits. Every one has a designed form (letters.ts) beside its plain words. */
export async function send(ctx: MutationCtx, to: string, subject: string, text: string, more: { html: string; name?: string; replyTo?: string }) {
  const id = await ctx.db.insert("outbox", { to, subject, text, ...more, tries: 0, createdAt: Date.now() });
  // With MAIL=off (tests and local work) the message stays in the table to be read there.
  if (process.env.MAIL !== "off") await ctx.scheduler.runAfter(0, internal.mail.deliver, { id });
}

/** A team's own logo for an email in its name, while its branding is on. The website stores every logo as a PNG, which each mail app can show. */
export async function logoOf(ctx: MutationCtx, team: Doc<"teams">): Promise<string | null> { return team.branding?.on && team.branding.logo ? await ctx.storage.getUrl(team.branding.logo) : null; }

/** Our sending address, under a team's own name when it has one. */
function from(name?: string) {
  const ours = process.env.MAIL_FROM ?? "climbOS <hello@climbos.app>", address = /<([^>]+)>/.exec(ours)?.[1] ?? ours;
  return name ? `"${name.replace(/[^\p{L}\p{N} .&'-]/gu, "").trim().slice(0, 60) || "Report"}" <${address}>` : ours;
}

export const take = internalMutation({
  args: { id: v.id("outbox") },
  handler: async (ctx, { id }) => {
    const m = await ctx.db.get(id);
    if (m) await ctx.db.patch(id, { tries: m.tries + 1 });
    return m;
  },
});
export const done = internalMutation({ args: { id: v.id("outbox") }, handler: async (ctx, { id }) => { if (await ctx.db.get(id)) await ctx.db.delete(id); } });

export const deliver = internalAction({
  args: { id: v.id("outbox") },
  handler: async (ctx, { id }) => {
    const m = await ctx.runMutation(internal.mail.take, { id });
    if (!m) return;
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json", "idempotency-key": id },
      body: JSON.stringify({ from: from(m.name), to: [m.to], subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}), ...(m.replyTo ? { reply_to: m.replyTo } : {}) }),
    }).catch(() => null);
    const temporary = !response || response.status === 429 || response.status >= 500;
    if (temporary && m.tries < 4) return void (await ctx.scheduler.runAfter(2 ** m.tries * 5000, internal.mail.deliver, { id }));
    if (!response?.ok) console.error("email not sent", response?.status); // never the address or the text
    await ctx.runMutation(internal.mail.done, { id });
  },
});

export const CODE_LIFE = 10 * MINUTE;
