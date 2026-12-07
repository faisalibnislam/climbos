// Screenshots of the climbOS Mac app (a debug build on a scratch data folder) with a sample workspace: fictional
// people and companies on reserved .example domains. Files in public/site/, 2560 × 1640 (a 1280 × 820 window at 2×),
// each the whole window with its own rounded corners. Retake them from the app when its screens change; never edit
// them by hand.
export type Shot = { src: string; alt: string; width: number; height: number };

const shot = (name: string, alt: string): Shot => ({ src: `/site/${name}.webp`, alt, width: 2560, height: 1640 });

export const SHOTS = {
  hero: shot("hero", "climbOS on a Mac: a campaign's email sequence with merge fields, and a preview written for one person"),
  find: shot("find", "Leads › People: names, titles, companies and each email's status, Verified or Risky"),
  person: shot("person", "A person's record with their checked work email, Enrich, Add to list and Add to campaign"),
  schedule: shot("schedule", "A campaign's sending hours: weekdays 9:00 to 17:00, in each person's own time zone"),
  approve: shot("approve", "A campaign's Before you launch checklist, ending in Send for approval"),
  pipeline: shot("pipeline", "The pipeline board with deals in Lead, Qualified, Booked or quoted and Won"),
  inbox: shot("inbox", "Outreach › Unibox: replies labelled Interested, Meeting booked, Question, Not now and Wrong person, with one conversation open"),
  signals: shot("signals", "Leads › Signals: replies, a meeting and a hiring signal per company, with category, confidence and strength"),
  reports: shot("reports", "Pipeline reports: win rate, won, open pipeline and weighted forecast, then each stage's numbers"),
  ask: shot("ask", "Ask climbOS: the assistant, which asks before it changes anything, with suggested questions"),
  mac: shot("mac", "Settings › Background work: Paused, Keep my Mac fast, Balanced or High priority"),
} satisfies Record<string, Shot>;
