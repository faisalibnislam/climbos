// A test of a competitor's site, read by the assistant or a program: both are told whose site it is.
import { expect, test, vi } from "vitest";
import type { Run } from "@climbos/engine";

const at = vi.hoisted(() => ({ row: {} as object }));
vi.mock("server-only", () => ({}));
vi.mock("./cloud", async (orig) => ({ ...(await orig<typeof import("./cloud")>()), cloud: async () => at.row }));
const { get } = await import("./api"), { run: tool } = await import("./assistant");
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const row = (competitor: boolean) => { const { visits, ...rest } = example.run; return { uuid: "u", host: "rival.example", status: "finished", score: 60, headline: "x", date: 1, updatedAt: 1, charged: 0, limit: 0, visitors: 1, done: 1, body: JSON.stringify(rest), visits: visits.map((v) => ({ body: JSON.stringify(v) })), competitor }; };

test("get_test says that the site is a competitor's, being watched", async () => {
  const asked = async () => [(await tool({ token: "t", team: "t1" } as never, "get_test", { id: "u" })).result, await get({ token: "t", source: "mcp" }, "u")] as { competitor?: string }[];
  at.row = row(true);
  for (const r of await asked()) expect(r.competitor).toBe("This is a competitor’s website that the team watches, not its own. The team can’t fix what is found here.");
  at.row = row(false);
  for (const r of await asked()) expect(r).not.toHaveProperty("competitor");
});
