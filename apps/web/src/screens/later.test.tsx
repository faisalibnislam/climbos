// @vitest-environment happy-dom
// Parts of a screen whose code comes after the first view: what stands there meanwhile, when it fails, and that the first view really doesn't bring them along.
import { act, useState } from "react";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), usePathname: () => "/app", useSearchParams: () => new URLSearchParams() }));
const { draw, clear, said, click } = await import("./dom.fixture"), { later } = await import("./later");
afterEach(clear);
const Tab = ({ name }: { name: string }) => { const [n, set] = useState(0); return <button onClick={() => set(n + 1)}>{`${name} ${n}`}</button>; };
const tick = () => act(async () => { await new Promise((go) => setTimeout(go, 5)); });

test("says what is coming until its code is there, and then draws at once wherever it stands", async () => {
  let come!: (c: typeof Tab) => void, asked = 0;
  const Part = later(() => { asked++; return new Promise<typeof Tab>((go) => { come = go; }); }, "Opening the problems");
  await draw(<Part name="Problems" />);
  expect(said()).toContain("Opening the problems");
  come(Tab); await tick();
  expect(said()).toContain("Problems 0"); expect(said()).not.toContain("Opening");
  await click("button", "Problems 0"); expect(said()).toContain("Problems 1");
  await clear(); await draw(<Part name="Again" />);
  expect([said().includes("Again 0"), asked]).toEqual([true, 1]);
});
test("one made ready before it is opened never shows a wait", async () => {
  const Part = later(async () => Tab, "Opening the problems"), seen: string[] = [];
  await Part.ready();
  const { renderToStaticMarkup } = await import("react-dom/server");
  seen.push(renderToStaticMarkup(<Part name="Problems" />));
  expect(seen[0]).toContain("Problems 0");
});
test("one that can’t be had says so, and can be asked for again", async () => {
  let down = true;
  const Part = later(async () => { if (down) throw new Error("ChunkLoadError"); return Tab; }, "Opening the problems");
  await draw(<Part name="Problems" />); await tick();
  expect(said()).toContain("This part didn’t load. Check your connection, then try again.");
  down = false; await click("button", "Try again"); await tick();
  expect(said()).toContain("Problems 0");
});
test("a sheet leaves its place empty until it can be drawn", async () => {
  await draw(<div>{(() => { const Part = later(() => new Promise<typeof Tab>(() => {})); return <Part name="x" />; })()}</div>);
  expect(said()).toBe("");
});
/** What a file brings along at once: its own imports, without types and without what it asks for later. */
const brings = (file: string) => [...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/^(?:import|export)(?! type)[^;]*? from "([^"]+)";/gm)].map((m) => m[1]!);
test("the first view of a report, and New test, don’t bring the large parts along", () => {
  expect(brings("./test.tsx")).not.toContain("./new-test-types"); // the people of every ready-made group
  for (const part of ["./visitors-extra", "./report-problems", "./compare-extra", "./step-page", "./groups-extra", "./report-technical-extra", "./after", "./visitor-player", "./report-sharing", "./study", "./visitors", "./panel-card"]) expect(brings("./report.tsx")).not.toContain(part);
  for (const part of ["./visitors", "./compare-extra", "./schedules", "@/lib/study"]) expect(brings("./new-test.tsx")).not.toContain(part);
  expect(brings("./panel-card.tsx")).not.toContain("./report");
  for (const f of ["./badge.tsx", "./chart.tsx", "./audience-bar.tsx"]) for (const part of ["./visitors", "./report", "./study"]) expect(brings(f)).not.toContain(part);
});
test("whoever uses the hill’s styles brings them itself", () => {
  const folder = `${import.meta.dirname}/`, files = readdirSync(folder).filter((f) => f.endsWith(".tsx") && !f.includes(".test.") && /\bhill-go\b/.test(readFileSync(folder + f, "utf8")));
  expect(files.length).toBeGreaterThan(2);
  for (const f of files) { const has = readFileSync(folder + f, "utf8"); expect([f, /import "@\/ui\/hill\.css"|from "@\/ui\/hill"|from "\.\/new-test-steps"/.test(has)]).toEqual([f, true]); }
});
