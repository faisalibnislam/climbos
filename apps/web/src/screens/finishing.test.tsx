// What is on the screen while the cloud asks Google or Meta: climbOS, a bar, and who is being asked. The rest is clicked through in WebKit.
import { expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("server-only", () => ({}));
const { Finishing, WITH } = await import("./finishing"), { default: Page } = await import("@/app/(app)/link/wait/page");
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("it says who is being asked, with the bar there from the start", () => {
  const said = Object.fromEntries((Object.keys(WITH) as (keyof typeof WITH)[]).map((from) => [from, text(renderToStaticMarkup(<Finishing from={from} id="x" />))]));
  expect(said).toEqual({ google: "Finishing with Google…", meta: "Finishing with Meta…", app: "Finishing the connection…" });
  // `wait` holds a bar back for half a second.
  expect(renderToStaticMarkup(<Finishing from="google" id="x" />)).toMatch(/role="status" class="(?!wait)/);
});
test("the address can't put words on it", async () => {
  for (const p of [{ with: "toString", id: "x" }, { with: "<b>Hi</b>" }, { with: ["google", "meta"] }, {}]) expect(text(renderToStaticMarkup(await Page({ searchParams: Promise.resolve(p) })))).toBe("Finishing the connection…");
  expect(text(renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ with: "meta", id: "x" }) })))).toBe("Finishing with Meta…");
});
