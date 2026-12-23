import made from "../../../content/checklists.json";
import type { Group } from "./ticks";
type List = { slug: string; title: string; description: string; lede: string; groups: Group[]; next: string[] };
const ART: Record<string, string> = { checkout: "checkout-testing", "landing-page": "landing-page-review", newsletter: "newsletter-checklist", "usability-test-plan": "think-aloud-testing", accessibility: "accessibility-beyond-the-checker", "website-launch": "website-redesign-testing" };
export const LISTS = (made as List[]).map((l) => ({ ...l, art: ART[l.slug] ?? "checklists" }));
