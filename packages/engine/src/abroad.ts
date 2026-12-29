// What a finished report says, as the texts a translation needs: the page as a link and as a file show it, and the few sentences others are told of it.
import { phrases } from "./language.ts";
import { reportHtml, type Brand } from "./report.ts";
import type { Audit, Run } from "./types.ts";

/** Said with every audit that somebody asked for on another website. */
export const SIMULATED = "The visitors are simulated. They are good at finding problems and don’t predict sales.";
/** What the technical checks found, which people hear of before anybody visits. */
export const checkTexts = (audit: Audit): string[] => [...new Set(audit.checks.flatMap((c) => (c.result === "fail" || c.result === "warning" ? [c.title, c.detail] : [])).map((t) => t.trim()).filter(Boolean))];
/** Names stay as they are, and so does what a team wrote itself on its pages. */
export const namesIn = (run: Run, brand?: Pick<Brand, "company" | "look"> | null) => [...(brand?.look?.report.intro.split("\n").map((x) => x.trim()) ?? []), ...(brand?.look?.report.button ? [brand.look.report.button.label] : []), ...run.setup.personas.flatMap((p) => [p.name, p.name.split(" ")[0]!]), run.site?.name ?? "", brand?.company ?? "", "climbOS"];
/**
 * Every text of a report, once each. Dates are in UTC, so each reader's page has the same words. The shared page leaves out the comparison and the PDF
 * words two labels differently, so all three are read.
 */
export function reportTexts(run: Run, o: { brand?: Brand | null; previous?: Run; panel?: Run; fromAd?: boolean } = {}): string[] {
  const { brand, previous, panel, fromAd } = o, names = namesIn(run, brand), picture = () => "";
  return [...new Set([{ previous, panel, pdf: true }, { previous, panel, pdf: false }, {}].flatMap((x) => phrases(reportHtml(run, { brand, timeZone: "UTC", picture, fromAd, ...x }), names)))];
}
/** What the website that asked for the report is told of it: the headline, the findings and the checks. */
export const toldTexts = (run: Run): string[] => [run.analysis?.headline ?? "", ...(run.analysis?.findings ?? []).flatMap((f) => [f.title, f.recommendation]), SIMULATED].map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean).concat(run.audit ? checkTexts(run.audit) : []);
