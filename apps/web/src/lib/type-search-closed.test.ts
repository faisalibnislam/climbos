// What can't be started yet isn't found, whatever somebody calls it. In a file of its own, since what can be started is settled as the app loads.
import { expect, test, vi } from "vitest";
vi.hoisted(() => { delete process.env.CLIMBOS_COMING; });
const { COMING } = await import("@climbos/engine"), { searchTypes, CALLED } = await import("./type-search");
test("a type that is still coming is not among the results", () => {
  for (const [type, names] of Object.entries(CALLED)) if (COMING.includes(type as never)) for (const name of names!) expect([name, searchTypes(name).types]).not.toEqual([name, expect.arrayContaining([type])]);
  expect(searchTypes("newsletter").types[0]).toBe("newsletter");
});
