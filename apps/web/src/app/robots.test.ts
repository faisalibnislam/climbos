// Who may read what. Search engines stay out of shared links; the bots that draw a link's preview in a chat or a feed may open them.
import { expect, test } from "vitest";
import robots from "./robots";

test("shared links are closed to search engines and open to the bots that draw a preview", () => {
  const rules = [robots().rules].flat(), of = (name: string) => rules.find((r) => [r.userAgent].flat().includes(name))!;
  expect(of("*").disallow).toContain("/r/");
  for (const bot of ["Twitterbot", "LinkedInBot", "facebookexternalhit", "Slackbot"]) { expect(of(bot).disallow, bot).not.toContain("/r/"); expect(of(bot).disallow, bot).toEqual(expect.arrayContaining(["/app", "/api/"])); }
});
