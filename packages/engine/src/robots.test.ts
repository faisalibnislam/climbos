import { expect, test } from "vitest";
import { robotsGroups, robotsSitemaps, robotsVerdict } from "./robots.ts";

const may = (robots: string, agent: string, path = "/") => robotsVerdict(robots, agent, path).allowed;
test("a crawler follows its own group, all of them together, and the one for everyone only when it has none", () => {
  const r = "User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nDisallow: /old\n\nUser-Agent: GOOGLEBOT/2.1\nDisallow: /cart # not for search\n";
  expect(may(r, "Googlebot")).toBe(true); expect(may(r, "googlebot", "/old/1")).toBe(false); expect(may(r, "Googlebot", "/cart")).toBe(false); expect(may(r, "bingbot")).toBe(false);
  expect(may("User-agent: Googlebot-News\nDisallow: /", "Googlebot")).toBe(true); expect(may("User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /", "ClaudeBot")).toBe(false);
});
test("the longest rule counts, allow wins a tie, and stars and the end sign are read", () => {
  const r = "User-agent: *\nDisallow: /\nAllow: /$\nAllow: /shop\nDisallow: /shop/*.pdf$\nDisallow: /a\nAllow: /a";
  for (const [path, ok] of [["/", true], ["/blog", false], ["/shop/x", true], ["/shop/x.pdf", false], ["/shop/x.pdf?v=1", true], ["/a", true]] as const) expect([path, may(r, "bingbot", path)]).toEqual([path, ok]);
});
test("an empty rule closes nothing, a page in place of the file neither, and paths keep their case", () => {
  for (const r of ["User-agent: *\nDisallow:", "<!doctype html><title>Shop</title>", "", "Disallow: /"]) expect(may(r, "Googlebot")).toBe(true);
  expect(may("User-agent: *\nDisallow: /Shop", "Googlebot", "/shop")).toBe(true); expect(may("\ufeffuser-agent:*\r\ndisallow:/caf%c3%a9", "Googlebot", "/café")).toBe(false);
});
test("it says which line decided, for whom, and which sitemaps are named", () => {
  expect(robotsVerdict("User-agent: *\nDisallow: /shop", "Googlebot", "/shop/1")).toEqual({ allowed: false, rule: "Disallow: /shop", group: "*" });
  expect(robotsVerdict("User-agent: GPTBot\nDisallow: /", "GPTBot", "/")).toMatchObject({ rule: "Disallow: /", group: "gptbot" });
  expect(robotsGroups("User-agent: a\nUser-agent: b\nAllow: /x")).toMatchObject([{ agents: ["a", "b"], rules: [{ allow: true, path: "/x" }] }]);
  expect(robotsSitemaps("Sitemap: https://a.example/s.xml\nuser-agent: *\n sitemap : https://a.example/t.xml # two")).toEqual(["https://a.example/s.xml", "https://a.example/t.xml"]);
});
