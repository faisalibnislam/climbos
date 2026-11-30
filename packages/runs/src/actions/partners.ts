// Partner actions: the owner confirms which businesses Find turned up should
// be partners; climbOS saves them in Partners with a referral code each.

import { z } from "zod";
import { LIMITS, SECONDS } from "../limits";
import { count, line, url } from "../schemas";
import { companyKey, type FindOutput } from "./leads";
import { defineAction, outputOf, plural, type CompaniesOutput } from "./define";
import type { DraftTarget } from "./outreach";

export type ConfirmOutput = FindOutput;

export const confirm = defineAction({
  key: "partners.confirm",
  title: "Ask the owner which candidates should be partners (the run pauses)",
  params: z.object({ from: line(40, "find"), max: count(1, LIMITS.partners, 8) }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: 0, text: `You pick up to ${p.max} partners from what Find turns up` }),
  async run(p, ctx) {
    const { candidates, searches, notices } = outputOf<FindOutput>(ctx, p.from);
    const shown = candidates.slice(0, Math.min(LIMITS.partners, Math.max(p.max * 2, p.max)));
    if (!shown.length) return { output: { candidates: [], searches, notices }, summary: "Find turned up no partner candidates." };
    const options = shown.map((c) => ({
      value: companyKey(c.company),
      label: c.company.name,
      detail: [c.company.category, c.company.city, c.company.website?.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")].filter(Boolean).join(" · "),
    }));
    const picked = ctx.ask<string[]>({
      key: "partners",
      kind: "multi",
      label: "Which of these should be your partners?",
      help: "climbOS adds each one to Partners with its own referral link, then drafts an intro email for you to approve.",
      options,
      max: p.max,
      required: true,
      value: options.slice(0, p.max).map((o) => o.value),
    });
    const want = new Set((Array.isArray(picked) ? picked : []).map(String));
    const chosen = shown.filter((c) => want.has(companyKey(c.company))).slice(0, p.max);
    return { output: { candidates: chosen, searches, notices }, summary: `You picked ${plural(chosen.length, "partner", "partners")}.` };
  },
});

export type CreateOutput = CompaniesOutput & { targets: DraftTarget[]; partnerIds: string[] };

export const create = defineAction({
  key: "partners.create",
  title: "Save partners in Partners with a referral link each",
  params: z.object({ from: line(40, "confirm"), destination: url(), prefix: line(12, "ref") }),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write * 2, text: "Add them to Partners, each with a referral code" }),
  async run(p, ctx) {
    const { candidates } = outputOf<ConfirmOutput>(ctx, p.from);
    if (!candidates.length) return { output: { companyIds: [], targets: [], partnerIds: [] }, summary: "No partners to add." };
    if (!p.destination) throw new Error("Add your website in Business profile so referral links have somewhere to go.");
    const saved = await ctx.services.leads.addCompanies(candidates.map((c) => c.company));
    const prefix = p.prefix.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10) || "ref";
    const targets: DraftTarget[] = [];
    const partnerIds: string[] = [];
    for (const [i, c] of candidates.entries()) {
      const s = saved[i];
      if (!s) continue;
      if (s.created) await ctx.record({ kind: "company", ref: s.id, label: c.company.name, link: `leads/companies/${s.id}` });
      const partner = await ctx.services.partners.createPartner({ name: c.company.name, email: c.company.email, website: c.company.website, niche: c.company.category, location: c.company.city });
      await ctx.record({ kind: "partner", ref: partner.id, label: c.company.name, link: "partners" });
      const link = await ctx.services.partners.createReferralLink({ partnerId: partner.id, destination: p.destination, label: `Referrals from ${c.company.name}`.slice(0, 120), prefix });
      await ctx.record({ kind: "referral_link", ref: link.id, label: `${c.company.name}: ${link.code}`, link: "partners" });
      partnerIds.push(partner.id);
      targets.push({ companyId: s.id, extra: { referral_link: link.url, partner: c.company.name } });
    }
    return {
      output: { companyIds: targets.map((t) => t.companyId), targets, partnerIds },
      summary: `Added ${plural(partnerIds.length, "partner", "partners")}, each with a referral code.`,
    };
  },
});

export const partnerActions = [confirm, create];
