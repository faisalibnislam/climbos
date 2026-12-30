// What a program reads of a team's branding: what it always read. The rest is the team's own look, and a licensed font isn't for handing on.
import { expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
const at = vi.hoisted(() => ({ brand: null as unknown }));
vi.mock("./cloud", async (original) => ({ ...(await original<object>()), cloud: async () => at.brand }));
const { branding } = await import("./api"), who = { token: "cos_x", source: "api" } as never;
test("is its company, color, website, footer and logo, and nothing of its look", async () => {
  const old = { company: "Airly", color: "#112233", website: "", footer: "", logo: "https://store.test/logo" }; at.brand = { ...old, look: {}, pictures: { square: "https://store.test/sq" }, drawn: {}, fonts: { text: { url: "https://store.test/font", name: "Licensed" } } };
  expect(await branding(who)).toEqual(old); at.brand = null; expect(await branding(who)).toBeNull();
});
