// The documentation of what is met part by part: there once those types can be started and not a word of it before. Its examples are held to the API in server/api-start.test.ts and api-parts.test.ts.
import { afterEach, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { COMING, READ_KINDS } from "@climbos/engine";

vi.mock("server-only", () => ({}));
vi.mock("next/link", () => ({ default: ({ children, ...p }: { children: React.ReactNode; href: string }) => <a {...p}>{children}</a> }));
vi.mock("@/site/state", () => ({ openings: async () => ({ api: true }) }));
const { default: Docs } = await import("@/app/(site)/docs/page"), { API_EXAMPLES, shown, STOPS_EXAMPLE } = await import("@/lib/api-examples");
const page = async () => renderToStaticMarkup(await Docs()).replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
afterEach(() => { vi.unstubAllEnvs(); });

test("nothing of it is told while the types are coming", async () => {
  vi.stubEnv("CLIMBOS_COMING", "");
  if (!COMING.length) return;
  const html = await page();
  expect(html).toContain("Developer documentation"); expect(html).toContain(shown(STOPS_EXAMPLE));
  expect(html).not.toMatch(/estimate_only|\/works|videoScript|audioAd|Writing, video/);
});
test("each type has its request and its answer, and the page says what it takes and what it can’t tell", async () => {
  vi.stubEnv("CLIMBOS_COMING", "1");
  const html = await page();
  for (const type of READ_KINDS) { const x = API_EXAMPLES[type]!; expect(html).toContain(x.name); expect(html).toContain(shown(x.ask)); expect(html).toContain(shown(x.answer)); }
  expect(html).toContain('href="#parts"'); expect(html).toContain('id="parts"');
  for (const says of ["estimate_only", "GET /works", "aside", "They don’t hear it", "don’t predict what real people pay", "own or may test"]) expect(html).toContain(says);
  expect(html).not.toMatch(/gemini|google|anthropic|convex|\bMac\b/i);
});
test("an example is written as JSON that a program reads", () => { for (const { ask, answer } of Object.values(API_EXAMPLES)) for (const v of [ask, answer]) expect(JSON.parse(shown(v))).toEqual(v); });
