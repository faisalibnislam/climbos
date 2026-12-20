// What campaigns adds to the parts everything shares: public addresses, timed jobs and what goes when a team is deleted.
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { oneClickDoor, pageDoor } from "../preferences";
import { clickDoor, resendDoor } from "../sending";
import type { Plug } from "./shared";

const of = (table: "segmentSeen" | "segmentSizes" | "clicks" | "topics" | "mailings" | "stepMails") => async (ctx: MutationCtx, team: Id<"teams">) => { const l = await ctx.db.query(table).withIndex("by_team", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; };
export const campaignsPlug: Plug = {
  doors: (http) => {
    http.route({ path: "/in/resend", method: "POST", handler: resendDoor });
    http.route({ pathPrefix: "/c/", method: "GET", handler: clickDoor });
    http.route({ pathPrefix: "/u/", method: "POST", handler: oneClickDoor });
    http.route({ pathPrefix: "/u/", method: "GET", handler: pageDoor });
  },
  clocks: (crons) => {
    crons.interval("keep campaigns going", { minutes: 1 }, internal.sending.tick, {});
    crons.interval("send what automations left waiting", { minutes: 1 }, internal.automationSend.tick, {});
    crons.interval("keep segments up to date", { minutes: 5 }, internal.segments.tick, {});
  },
  erase: [
    of("segmentSeen"), of("segmentSizes"), of("clicks"), of("topics"), of("mailings"), of("stepMails"),
    async (ctx, team) => { const l = await ctx.db.query("oneMails").withIndex("by_hash", (q) => q.eq("team", team)).take(15); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("segmentPeople").withIndex("by_of", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("sends").withIndex("by_person", (q) => q.eq("team", team)).take(300); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("campaignMails").withIndex("by_team", (q) => q.eq("team", team)).take(15); for (const r of l) await ctx.db.delete(r._id); return l.length; },
    async (ctx, team) => { const l = await ctx.db.query("campaignPictures").withIndex("by_team", (q) => q.eq("team", team)).take(100); for (const r of l) { await ctx.storage.delete(r.file); await ctx.db.delete(r._id); } return l.length; },
    async (ctx, team) => { const l = [...(await ctx.db.query("campaigns").withIndex("by_team", (q) => q.eq("team", team)).take(100)), ...(await ctx.db.query("segments").withIndex("by_team", (q) => q.eq("team", team)).take(100)), ...(await ctx.db.query("mailDays").withIndex("by_day", (q) => q.eq("team", team)).take(100))]; for (const r of l) await ctx.db.delete(r._id); return l.length; },
  ],
};
