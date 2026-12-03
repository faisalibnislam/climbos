// The Overview's getting-started checklist (docs/ux-audit-1.5.md section 4, idea 12): the few things that make
// climbOS useful, in the order the business profile suggests, each with why and one button. It disappears once
// everything is done. Nothing here is set up by hand: each step's button goes to the one place that does it.

import { leadsFirst } from "./overview-order";

export type GettingStartedFacts = {
  /** The business profile: website, goal and who they sell to. */
  profile: { website_url?: string | null; goal?: string | null; business_model?: string | null; profile?: unknown } | null;
  /** A website check has finished. */
  siteChecked: boolean;
  /** Leads in this workspace (people). */
  leads: number;
  /** Mailboxes connected for outreach. */
  mailboxes: number;
  /** Campaigns sent for approval or further (not drafts). */
  campaignsSent: number;
};

export type GettingStartedStep = {
  key: "profile" | "site" | "leads" | "mailbox" | "campaign";
  title: string;
  /** Why it's suggested, from the business profile. One line. */
  why: string;
  done: boolean;
  href: string;
  action: string;
};

/** Whether the profile says enough to rank leads and write emails: a website or a goal, and who they sell to. */
export function profileReady(p: GettingStartedFacts["profile"]): boolean {
  if (!p) return false;
  const models = ((p.profile as { icp?: { models?: unknown } } | null)?.icp?.models ?? []) as unknown[];
  return !!(p.website_url?.trim() || p.goal?.trim()) && !!(p.business_model || models.length);
}

/** The steps, in the order that fits this business. Empty once every step is done (the card then disappears). */
export function gettingStarted(slug: string, f: GettingStartedFacts): GettingStartedStep[] {
  const base = `/app/${slug}`;
  const b2b = leadsFirst(f.profile);
  const steps: Record<GettingStartedStep["key"], GettingStartedStep> = {
    profile: {
      key: "profile",
      title: "Tell climbOS about your business",
      why: "Every suggestion, lead score and email starts from it.",
      done: profileReady(f.profile),
      href: `${base}/settings/business`,
      action: "Open the business profile",
    },
    site: {
      key: "site",
      title: "Check your website",
      why: b2b ? "Buyers look you up before they answer." : "It's where your customers find you, so it comes first.",
      done: f.siteChecked,
      href: `${base}/plan`,
      action: "Check my website",
    },
    leads: {
      key: "leads",
      title: "Find your first leads",
      why: b2b ? "You sell to businesses, so the right people come first." : "Local partners and repeat buyers, from your profile.",
      done: f.leads > 0,
      href: `${base}/leads/directory`,
      action: "Find people",
    },
    mailbox: {
      key: "mailbox",
      title: "Connect a mailbox",
      why: "Emails go out from your own address, one click with Google or Microsoft.",
      done: f.mailboxes > 0,
      href: `${base}/outreach/mailboxes`,
      action: "Connect a mailbox",
    },
    campaign: {
      key: "campaign",
      title: "Send your first campaign for approval",
      why: "Send a test to yourself first; nothing goes out until an Owner or Admin approves it.",
      done: f.campaignsSent > 0,
      href: `${base}/outreach/campaigns`,
      action: "Open campaigns",
    },
  };
  const order: GettingStartedStep["key"][] = b2b ? ["profile", "leads", "mailbox", "campaign", "site"] : ["profile", "site", "leads", "mailbox", "campaign"];
  const list = order.map((k) => steps[k]);
  return list.every((s) => s.done) ? [] : list;
}
