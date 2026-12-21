// The visitor editor shows a person's work and media, and can turn each off.
import { expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { personas, type Persona } from "@climbos/engine";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({}), usePathname: () => "/" }));
const { WorkAndMedia } = await import("./visitors");
const plain: Persona = { ...personas[0]!, work: undefined, media: undefined }, busy: Persona = { ...plain, work: { level: "director", industry: "industrial software", companySize: "201-1000", buys: "influences" }, media: { networks: ["linkedin", "youtube"], inbox: "overflowing", adBlocker: true } };

test("a person with work and media shows both", () => {
  const out = renderToStaticMarkup(<WorkAndMedia p={busy} set={() => {}} />);
  for (const words of ["Work and media", "Director", "industrial software", "201–1,000 people", "Has a say", "LinkedIn", "Overflowing", "Ad blocker"]) expect(out).toContain(words);
  expect(out.match(/role="checkbox" aria-checked="true"/g)).toHaveLength(2);
  // The switches keep a hidden input for forms. Nothing native is shown.
  expect(out).not.toMatch(/<select|type="checkbox"(?! aria-hidden="true")/);
});

test("a person without them shows only the two switches", () => {
  const out = renderToStaticMarkup(<WorkAndMedia p={plain} set={() => {}} />);
  expect(out).toContain("At work");
  expect(out).toContain("Social and email");
  expect(out).not.toContain("Company size");
  expect(out).not.toContain("Inbox");
});
