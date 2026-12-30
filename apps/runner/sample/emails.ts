// Takes a picture of emails climbOS sends, for the brand page: node --import tsx sample/emails.ts <address of the running site> → apps/web/public/site/mail/
// The code that writes the real ones draws them, with made-up people and shops. The few words that aren't in a function of their own are copied from the file named beside them.
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { webkit } from "playwright";
import sharp from "sharp";

const site = process.argv[2] ?? "http://localhost:3477", out = new URL("../../web/public/site/mail/", import.meta.url);
process.env.SITE_URL = site;
const { button, code, letter, p, pair, quiet, quote, small } = await import("../../cloud/convex/letters.ts"), { digestOf } = await import("../../cloud/convex/digest.ts");
const stop = quiet("Stop these emails", `${site}/app/settings/account`), invited = "Ann Lee invited you to join the team “Larkmoor Tea” on climbOS.";
const MAIL: Record<string, string> = {
  week: digestOf({ team: "Larkmoor Tea", moved: [{ host: "larkmoor.example", before: 58, after: 71, uuid: "a" }, { host: "shop.larkmoor.example", before: 80, after: 74, uuid: "b" }], fresh: [{ host: "larkmoor.example", title: "Delivery price only shows in the basket", severity: "critical" }, { host: "larkmoor.example", title: "The basket and the page show two prices", severity: "medium" }], fixed: [{ host: "larkmoor.example", title: "Order button did nothing", severity: "critical" }] } as Parameters<typeof digestOf>[0], site)!.html,
  // auth.ts
  code: letter({ title: "Your code", art: "key", peek: "", body: p("Type this code to set your password. It works for 10 minutes.") + code("482 913") + small("climbOS never asks for this code by phone, chat or email. If you didn’t ask for it, ignore this message.") }),
  // teams.ts
  invited: letter({ title: "You’re invited", art: "people", peek: "", body: p(invited) + button("Join the team", site) + small("Continue with Google, or choose “Set your password” if you’re new, using this email address. The invitation ends in 14 days.") }),
  // ready.ts
  ready: letter({ title: "Your report is ready", art: "words", peek: "", body: p("larkmoor.example", "font-weight:600;margin-bottom:12px;") + pair(["Grade", "C"], ["Out of 100", "71"], "#eef9dd") + p("Everyone understood the shop, but almost everyone left before ordering.") + button("Read the report", site) + small("The visitors are simulated. They are good at finding problems and don’t predict sales."), why: stop }),
  // ready.ts
  paused: letter({ title: "Your test is paused", art: "credit", peek: "", body: p("larkmoor.example", "font-weight:600;margin-bottom:8px;") + p("The team doesn’t have enough credits left. Once it has more, someone can continue the test.") + p("Nothing is lost. It goes on from where it stopped.") + button("Open the test", site), why: stop }),
  // auth.ts
  changed: letter({ title: "Your password was changed", art: "key", peek: "", body: p("A new password was set for your climbOS account, and your other devices were signed out.") + p("If this wasn’t you, set a new password right away and reply to this email.") + button("Set a new password", site) }),
  // comments.ts
  mentioned: letter({ title: "Ann Lee mentioned you", art: "words", peek: "", body: p("On the report for larkmoor.example:") + quote("Ann Lee", "Can we show the delivery price beside the basket this week? Three of six people left there.") + button("Open the comment", site) }),
};
await mkdir(out, { recursive: true });
const engine = await webkit.launch();
await Promise.all(Object.entries(MAIL).map(async ([name, html]) => {
  const page = await engine.newPage({ viewport: { width: 640, height: 600 }, deviceScaleFactor: 2, bypassCSP: true });
  await page.goto(`${site}/robots.txt`); await page.setContent(html, { waitUntil: "networkidle" });
  // The ground around an email belongs to the mail app, so the picture stops at the email itself.
  const shot = await page.locator("table table, table[style*=radius]").first().screenshot({ omitBackground: true }), to = (end: string) => fileURLToPath(new URL(`${name}${end}.webp`, out));
  const { width, height } = await sharp(shot).metadata(); console.log(name, width, height);
  await Promise.all([sharp(shot).webp({ quality: 86 }).toFile(to("")), sharp(shot).resize({ width: 760 }).webp({ quality: 80 }).toFile(to("-s"))]);
}));
await engine.close();
