import { describe, expect, it } from "vitest";
import { fromThisSite } from "./same-origin";

const origin = "https://climbos.app";
const h = (init: Record<string, string>) => new Headers(init);

describe("fromThisSite", () => {
  it("accepts same-origin requests", () => {
    expect(fromThisSite(h({ "sec-fetch-site": "same-origin" }), origin)).toBe(true);
    expect(fromThisSite(h({ referer: "https://climbos.app/app/acme/money" }), origin)).toBe(true);
  });
  it("refuses cross-site, same-site and direct requests", () => {
    expect(fromThisSite(h({ "sec-fetch-site": "cross-site" }), origin)).toBe(false);
    expect(fromThisSite(h({ "sec-fetch-site": "same-site" }), origin)).toBe(false);
    expect(fromThisSite(h({ "sec-fetch-site": "none" }), origin)).toBe(false);
    expect(fromThisSite(h({ "sec-fetch-site": "cross-site", referer: "https://climbos.app/" }), origin)).toBe(false);
    expect(fromThisSite(h({ referer: "https://evil.example/" }), origin)).toBe(false);
    expect(fromThisSite(h({}), origin)).toBe(false);
  });
});
