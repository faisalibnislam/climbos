// The navigation and the people pages say "People"; the route, report tabs and test settings keep "Visitors".
import { expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { builtIn } from "@climbos/engine";

const set = { id: "everyday", name: "Everyday people", about: "", people: builtIn[0]!.people.slice(0, 3) };
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({}), usePathname: () => "/" }));
vi.mock("./sets", async (orig) => ({ ...(await orig<typeof import("./sets")>()), useSets: () => ({ sets: [set], loaded: true }) }));
vi.mock("./app", async (orig) => ({ ...(await orig<typeof import("./app")>()), useApp: () => ({ team: "t", role: "owner" }) }));

const { NAV } = await import("./shell");
const { Visitors } = await import("./visitors");
const { default: Page, metadata } = await import("../app/(app)/app/visitors/page");
void Page;

test("the navigation row for /app/visitors is titled People", () => {
  const row = NAV.find((r) => r.href === "/app/visitors");
  expect(row?.title).toBe("People");
  expect(NAV.some((r) => r.title === "Visitors")).toBe(false);
});

test("the page title is People", () => expect(metadata.title).toBe("People"));

test("the people page says People, not visitors", () => {
  const out = renderToStaticMarkup(<Visitors />);
  for (const words of [">People<", "Create people", "Add a person", "Search people", "Group"]) expect(out).toContain(words);
  expect(out).not.toMatch(/Create visitors|Add visitor|Search visitors|Visitor group/);
});

test("the people page offers a group from traffic beside creating people", () => {
  const out = renderToStaticMarkup(<Visitors />);
  expect(out.indexOf("From your traffic")).toBeGreaterThan(-1);
  expect(out.indexOf("From your traffic")).toBeLessThan(out.indexOf("Create people"));
});
