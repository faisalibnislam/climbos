// @vitest-environment happy-dom
// A visitor's picture: from climbOS's own address, then from the store of pictures, and initials only when neither answers.
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/app", useSearchParams: () => new URLSearchParams() }));
const { draw, clear, said } = await import("./dom.fixture"), { Badge } = await import("./badge"), { person } = await import("./audit.fixture");
afterEach(clear);
const img = () => document.querySelector("img"), src = () => img()?.getAttribute("src"), breaks = () => act(async () => { img()!.dispatchEvent(new Event("error")); });
const hannah = { ...person("p1"), name: "Hannah Weber", face: "05912" } as never;

test("a picture that doesn't load is looked for in a second place before initials are shown", async () => {
  await draw(<Badge person={hannah} size={44} />); expect(src()).toBe("/faces/128/05912.webp"); expect(said()).toBe("");
  await breaks(); expect(src()).toBe("https://avatars.climbos.app/128/05912.webp"); expect(said()).toBe("");
  await breaks(); expect(img()).toBeNull(); expect(said()).toBe("HW");
});
test("someone else in the same place starts anew", async () => {
  await draw(<Badge person={hannah} />); await breaks(); await breaks();
  await draw(<Badge person={{ ...(hannah as object), face: "00248" } as never} size={80} />); expect(src()).toBe("/faces/512/00248.webp");
});
