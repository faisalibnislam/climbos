// Starting points for email, ad, post, banner and document tests: who meets it, how many and in which feed, never the words or pictures themselves.
import type { Devices, SubjectType } from "@climbos/engine";
import type { Draft } from "@/screens/app";

export type Template = { id: string; type: "newsletter" | "coldEmail" | "searchAd" | "socialAd" | "socialPost" | "banner" | "deck" | "proposal" | "onePager" | "pressRelease" | "jobPost" | "sequence" | "productEmail" | "appListing" | "youtube" | "aiAnswer" | "brandVoice" | "support"; title: string; note: string; set: string; count: number; devices: Devices; quick: boolean; confirm: boolean; /** For a search ad: the people who click go on to its landing page. */ landing?: boolean; /** Choices about where it is met, such as the feed or the inbox, the kind of document, or when an email arrives. */ fields?: Record<string, string> };

export const TEMPLATES: Template[] = [
  { id: "monthly-newsletter", type: "newsletter", title: "Monthly newsletter", note: "Everyday people on phones and computers", set: "built-in", count: 10, devices: "mixed", quick: false, confirm: true },
  { id: "sale-newsletter", type: "newsletter", title: "Sale or promotion", note: "Shoppers in the US, reading on phones", set: "us-shoppers", count: 10, devices: "phone", quick: false, confirm: true },
  { id: "product-update", type: "newsletter", title: "Product update", note: "Working professionals in the US", set: "us-professionals", count: 10, devices: "mixed", quick: false, confirm: false },
  { id: "newsletter-quick", type: "newsletter", title: "Quick subject check", note: "Three readers, a mix of Americans", set: "us-mix-1", count: 3, devices: "mixed", quick: true, confirm: true },
  { id: "cold-first", type: "coldEmail", title: "First cold email", note: "Professionals in the US, on a computer", set: "us-professionals", count: 10, devices: "desktop", quick: false, confirm: true },
  { id: "cold-follow-up", type: "coldEmail", title: "Follow-up email", note: "Professionals in the US, on a computer", set: "us-professionals", count: 10, devices: "desktop", quick: false, confirm: false },
  { id: "cold-small-business", type: "coldEmail", title: "To small-business owners", note: "Small-business owners in the US", set: "us-small-business", count: 10, devices: "mixed", quick: false, confirm: true },
  { id: "cold-quick", type: "coldEmail", title: "Quick check", note: "Three professionals, on a computer", set: "us-professionals", count: 3, devices: "desktop", quick: true, confirm: true },
  { id: "ad-local-service", type: "searchAd", title: "Local service", note: "A mix of Americans, searching on phones", set: "us-mix-1", count: 10, devices: "phone", quick: false, confirm: false, landing: true },
  { id: "ad-online-shop", type: "searchAd", title: "Online shop", note: "Shoppers in the US, on phones and computers", set: "us-shoppers", count: 10, devices: "mixed", quick: false, confirm: false, landing: true },
  { id: "ad-business-software", type: "searchAd", title: "Software for business", note: "Professionals in the US, on a computer", set: "us-professionals", count: 10, devices: "desktop", quick: false, confirm: false, landing: true },
  { id: "ad-quick", type: "searchAd", title: "Quick headline check", note: "Three searchers, a mix of Americans", set: "us-mix-1", count: 3, devices: "mixed", quick: true, confirm: true },
  { id: "social-ad-shop", type: "socialAd", title: "Shop ad in a photo feed", note: "Shoppers in the US, on phones", set: "us-shoppers", count: 10, devices: "phone", quick: false, confirm: false, fields: { feed: "photo" } },
  { id: "social-ad-work", type: "socialAd", title: "Business ad in a work feed", note: "Professionals in the US", set: "us-professionals", count: 10, devices: "mixed", quick: false, confirm: false, fields: { feed: "work" } },
  { id: "social-ad-video", type: "socialAd", title: "Short video ad", note: "A mix of Americans, on phones", set: "us-mix-1", count: 10, devices: "phone", quick: false, confirm: false, fields: { feed: "video" } },
  { id: "social-ad-quick", type: "socialAd", title: "Quick creative check", note: "Three viewers, a mix of Americans", set: "us-mix-1", count: 3, devices: "phone", quick: true, confirm: false, fields: { feed: "photo" } },
  { id: "post-launch", type: "socialPost", title: "Launch post on a work feed", note: "Professionals in the US", set: "us-professionals", count: 10, devices: "mixed", quick: false, confirm: false, fields: { feed: "work" } },
  { id: "post-photo", type: "socialPost", title: "Photo post for shoppers", note: "Shoppers in the US, on phones", set: "us-shoppers", count: 10, devices: "phone", quick: false, confirm: false, fields: { feed: "photo" } },
  { id: "post-short", type: "socialPost", title: "Short post", note: "A second mix of Americans", set: "us-mix-2", count: 10, devices: "mixed", quick: false, confirm: false, fields: { feed: "short" } },
  { id: "post-quick", type: "socialPost", title: "Quick hook check", note: "Three viewers, a mix of Americans", set: "us-mix-1", count: 3, devices: "mixed", quick: true, confirm: false, fields: { feed: "work" } },
  { id: "banner-set", type: "banner", title: "Banner set", note: "A mix of Americans, on phones and computers", set: "us-mix-1", count: 10, devices: "mixed", quick: false, confirm: false },
  { id: "banner-quick", type: "banner", title: "Quick banner check", note: "Three readers, a mix of Americans", set: "us-mix-1", count: 3, devices: "mixed", quick: true, confirm: false },
  { id: "deck-sales", type: "deck", title: "Sales deck to a buyer", note: "Professionals in the US, on a computer", set: "us-professionals", count: 10, devices: "desktop", quick: false, confirm: true },
  { id: "deck-pitch", type: "deck", title: "Pitch deck", note: "Professionals in the US, without a second group", set: "us-professionals", count: 10, devices: "desktop", quick: false, confirm: false },
  { id: "deck-quick", type: "deck", title: "Quick deck check", note: "Three professionals, on a computer", set: "us-professionals", count: 3, devices: "desktop", quick: true, confirm: false },
  { id: "proposal-committee", type: "proposal", title: "Proposal to a buying committee", note: "Professionals in the US, on a computer", set: "us-professionals", count: 10, devices: "desktop", quick: false, confirm: true },
  { id: "proposal-small", type: "proposal", title: "Quote to a small business", note: "Small-business owners in the US", set: "us-small-business", count: 10, devices: "mixed", quick: false, confirm: false },
  { id: "one-pager", type: "onePager", title: "One-pager skim", note: "Professionals in the US", set: "us-professionals", count: 10, devices: "mixed", quick: false, confirm: false, fields: { form: "onePager" } },
  { id: "case-study", type: "onePager", title: "Case study", note: "Professionals in the US", set: "us-professionals", count: 10, devices: "mixed", quick: false, confirm: false, fields: { form: "caseStudy" } },
  { id: "lead-magnet", type: "onePager", title: "Lead magnet", note: "Everyday people on phones and computers", set: "built-in", count: 10, devices: "mixed", quick: false, confirm: false, fields: { form: "leadMagnet" } },
  { id: "press-journalists", type: "pressRelease", title: "Press release to journalists", note: "Ten journalists and editors, on a computer", set: "journalists", count: 10, devices: "desktop", quick: false, confirm: false },
  { id: "job-post", type: "jobPost", title: "Job post", note: "Or write people for the role on the People page", set: "us-professionals", count: 10, devices: "mixed", quick: false, confirm: false },
  { id: "sequence-welcome", type: "sequence", title: "Welcome sequence", note: "Everyday people on phones and computers", set: "built-in", count: 10, devices: "mixed", quick: false, confirm: false },
  { id: "sequence-cold", type: "sequence", title: "Cold follow-ups", note: "Professionals in the US, in a work inbox", set: "us-professionals", count: 10, devices: "desktop", quick: false, confirm: false, fields: { inbox: "work" } },
  { id: "product-welcome", type: "productEmail", title: "Welcome email", note: "Minutes after someone signs up", set: "built-in", count: 10, devices: "mixed", quick: false, confirm: false, fields: { moment: "welcome" } },
  { id: "product-receipt", type: "productEmail", title: "Receipt", note: "Minutes after someone buys", set: "built-in", count: 10, devices: "mixed", quick: false, confirm: false, fields: { moment: "receipt" } },
  { id: "product-trial", type: "productEmail", title: "Trial ending", note: "Professionals whose free trial ends in three days", set: "us-professionals", count: 10, devices: "mixed", quick: false, confirm: false, fields: { moment: "trial" } },
  { id: "listing", type: "appListing", title: "App listing", note: "Everyday people, on phones", set: "built-in", count: 10, devices: "phone", quick: false, confirm: false },
  { id: "video", type: "youtube", title: "Video title and thumbnail", note: "Everyday people on phones and computers", set: "built-in", count: 10, devices: "mixed", quick: false, confirm: false },
  { id: "video-versions", type: "youtube", title: "Two thumbnails, same viewers", note: "Add your second thumbnail as version B", set: "built-in", count: 10, devices: "mixed", quick: false, confirm: false },
  { id: "ai-answer", type: "aiAnswer", title: "What an AI assistant says", note: "Ten professionals in the US, each with a question", set: "us-professionals", count: 10, devices: "desktop", quick: false, confirm: false },
  { id: "voice", type: "brandVoice", title: "Brand voice", note: "Everyday people on phones and computers", set: "built-in", count: 10, devices: "mixed", quick: false, confirm: false },
  { id: "support", type: "support", title: "Support replies", note: "Nine people, enough for three exchanges", set: "built-in", count: 9, devices: "mixed", quick: false, confirm: false },
];

/** The templates for one type of test: one to four each, none for a website, a page, a profile or a prototype. */
export const templatesFor = (type: SubjectType): Template[] => TEMPLATES.filter((t) => t.type === type);

/** The draft with the template's readers, devices, checks and landing page choice, and the feed a post is met in. What is tested, the website, a spending limit the person set and everything else typed stay as they are. */
export const applyTemplate = (d: Draft, t: Template): Draft => ({ ...d, set: t.set, sets: [], count: t.count, devices: t.devices, kind: t.quick ? "quick" : "full", limit: d.limit, confirm: t.confirm, landing: t.landing ?? false, template: t.id, ...(t.fields && d.subject ? { subject: { ...d.subject, fields: { ...d.subject.fields, ...t.fields } } } : {}) });

/** A change to the form: a hand-made change to the readers, devices, checks or landing page test puts away the template mark, since the form no longer matches it. */
export const edited = (part: Partial<Draft>): Partial<Draft> => (!("template" in part) && ("count" in part || "devices" in part || "kind" in part || "set" in part || "sets" in part || "confirm" in part || "landing" in part) ? { ...part, template: undefined } : part);
