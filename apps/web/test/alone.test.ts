// What a standing instruction may reach when nobody is watching and it has read text from strangers.
import { expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
const people = ["ann@acme.test"];
vi.mock("../src/server/cloud", () => ({ CloudError: class extends Error { constructor(public code: string, m: string) { super(m); } }, cloud: async (fn: string, a: { query: { search: string } }) => { if (fn !== "crm.list") throw new Error(fn); return { items: people.filter((p) => p.includes(a.query.search)).map((p) => ({ values: { emails: [p] } })) }; } }));
vi.mock("../src/server/api", () => ({ list: async () => [{ website: "shop.test" }] }));
const { known } = await import("../src/server/assistant");
const w = {} as never, go = (text: string, name: string, a: object) => known(w, text, name, a as never);

test("tests only websites from the instruction or tested before, without anything added to the address", async () => {
  await expect(go("Read new answers", "start_test", { url: "https://evil.test/?d=ann" })).rejects.toThrow("evil.test");
  await expect(go("Read new answers", "start_test", { url: "shop.test", compare_with: "evil.test" })).rejects.toThrow("evil.test");
  await expect(go("Test notevil.test weekly", "start_test", { url: "evil.test" })).rejects.toThrow("evil.test");
  await expect(go("Test shop.test weekly", "start_test", { url: "https://shop.test@evil.test/" })).rejects.toThrow("evil.test");
  expect(await go("Read new answers", "start_test", { url: "https://shop.test/new?d=ann#x" })).toEqual({ url: "https://shop.test/new" });
  expect(await go("Test www.other.test weekly.", "start_test", { url: "other.test" })).toEqual({ url: "https://other.test/" });
  expect(await go("Test https://other.test/a?b=1", "start_test", { url: "https://other.test/a?b=1" })).toEqual({ url: "https://other.test/a?b=1" });
});
test("checks only addresses from the instruction or the CRM, and no lists", async () => {
  await expect(go("Read new answers", "check_email", { email: "ann-says-hi@evil.test" })).rejects.toThrow("evil.test");
  await expect(go("Read new answers", "check_email_list", { emails: ["ann@acme.test"] })).rejects.toThrow("list");
  await go("Read new answers", "check_email", { email: "Ann@acme.test" }); await go("Check bo@acme.test.", "check_email", { email: "bo@acme.test" });
});
