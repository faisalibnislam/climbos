import "server-only";
// The report in the preview of a team's branding: a made-up one, drawn by the code that draws the real ones.
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { reportHtml, type Run } from "@climbos/engine";
import { cleanLook, LookError, tidy } from "@climbos/engine/brand";
import type { Result } from "@climbos/cloud/client";
import { changed } from "@/lib/branding";
import { CloudError } from "./cloud";
import { brandOf } from "./report";

type Saved = Result<"web", "looks.get">;
/** What is typed and not saved yet. */
export type Typed = { part?: unknown; brand?: { company?: string; color?: string; website?: string; footer?: string } };
const HEX = /^#[0-9a-f]{6}$/i;

export async function sampleReport(saved: Saved, { medium, part, brand = {} }: Typed & { medium: "report" | "pdf" }): Promise<string> {
  const { company, color = saved.color, website = saved.website, footer = saved.footer } = brand;
  if (!HEX.test(color)) throw new CloudError("invalid", "Use # and six digits or letters for a color, such as #1f6feb.");
  try {
    const now = { ...saved, company: tidy(company ?? "", 60) || saved.company, color, website: website.slice(0, 200), footer: tidy(footer, 300, true), look: cleanLook(part, changed(saved, { brand: { color } }).look) };
    return reportHtml(raw.run as unknown as Run, { brand: await brandOf({ ...now, logo: now.pictures.wide ?? null }), pdf: medium === "pdf" });
  } catch (e) { if (e instanceof LookError) throw new CloudError("invalid", e.message); throw e; }
}
