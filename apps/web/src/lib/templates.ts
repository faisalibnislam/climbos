// Starting points for newsletter, cold email and search ad tests: who meets it and how many, never the email or ad itself.
import type { Devices, SubjectType } from "@climbos/engine";
import type { Draft } from "@/screens/app";

export type Template = { id: string; type: "newsletter" | "coldEmail" | "searchAd"; title: string; note: string; set: string; count: number; devices: Devices; quick: boolean; confirm: boolean; /** For a search ad: the people who click go on to its landing page. */ landing?: boolean };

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
];

/** The templates for one type of test: four for a newsletter, four for a cold email, four for a search ad, none for anything else. */
export const templatesFor = (type: SubjectType): Template[] => TEMPLATES.filter((t) => t.type === type);

/** The draft with the template's readers, devices, checks and landing page choice. The email or ad, the website, a spending limit the person set and everything else typed stay as they are. */
export const applyTemplate = (d: Draft, t: Template): Draft => ({ ...d, set: t.set, sets: [], count: t.count, devices: t.devices, kind: t.quick ? "quick" : "full", limit: d.limit, confirm: t.confirm, landing: t.landing ?? false, template: t.id });

/** A change to the form: a hand-made change to the readers, devices, checks or landing page test puts away the template mark, since the form no longer matches it. */
export const edited = (part: Partial<Draft>): Partial<Draft> => (!("template" in part) && ("count" in part || "devices" in part || "kind" in part || "set" in part || "sets" in part || "confirm" in part || "landing" in part) ? { ...part, template: undefined } : part);
