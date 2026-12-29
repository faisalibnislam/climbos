import { describe, expect, test } from "vitest";
import { button, clientLetter, code, letter, list, ownButton, p, pair, quiet, quote, visitorLetter } from "../convex/letters";
import { digestOf } from "../convex/digest";

const NASTY = `<img src=x onerror="alert(1)">`;
describe("how emails look", () => {
  test("words from people and reports can't add markup", () => {
    const mail = letter({ title: NASTY, art: "words", peek: NASTY, body: p(NASTY) + quote(NASTY, NASTY) + pair([NASTY, NASTY], [NASTY, NASTY]) + list(NASTY, [{ text: NASTY, href: `https://a.test/"${NASTY}`, side: NASTY }]) + code(NASTY) + button(NASTY, NASTY), why: quiet(NASTY, NASTY) });
    expect(mail).not.toContain("<img src=x");
    expect(mail).not.toContain('onerror="');
    expect(clientLetter({ from: NASTY, host: NASTY, color: "#4d6043", grade: ["C", "71"], headline: NASTY, link: NASTY, stop: NASTY })).not.toContain("<img");
  });
  test("a client's report never names climbOS, and its words can be read on any brand colour", () => {
    const of = (color: string) => clientLetter({ from: "Northlight", host: "larkmoor.example", color, grade: ["C", "71"], headline: "Almost everyone left", link: "https://reports.northlight.example/x", stop: "https://reports.northlight.example/stop/y" });
    expect(of("#243c8f").toLowerCase()).not.toContain("climbos");
    expect(of("#243c8f")).toMatch(/<h1[^>]*color:#ffffff/);
    expect(of("#ffe066")).toMatch(/<h1[^>]*color:#161815/);
  });
  test("every email from climbOS has its logo, a way to its website, its help and its privacy page, and who sends it", () => {
    const mail = letter({ title: "Hello", art: "words", peek: "Hello", body: p("Hello"), why: quiet("Stop these emails", "https://climbos.app/app/settings/account") });
    for (const x of ["/email/logo.png", 'alt="climbOS"', "/questions", "/privacy", "Space Cherries LLC", "Stop these emails"]) expect(mail).toContain(x);
  });
  test("an email in a team's own name has its logo or its name, says why it came, and never names climbOS", () => {
    const m = { from: "Northlight", color: "#ffe066", title: "Start your audit", peek: "You asked for it", body: p("Press the button.") + ownButton("Start", "https://x.example", "#ffe066"), why: "If this wasn’t you, ignore this email." };
    expect(visitorLetter(m).toLowerCase()).not.toContain("climbos"); expect(visitorLetter(m)).toContain("Sent by Northlight. If this wasn’t you"); expect(visitorLetter(m)).not.toContain("<img"); expect(visitorLetter(m)).toMatch(/color:#161815[^>]*>Start</);
    expect(visitorLetter({ ...m, logo: "https://files.example/logo" })).toContain('<img src="https://files.example/logo" height="30" alt="Northlight"');
    expect(visitorLetter({ ...m, from: NASTY, title: NASTY, why: NASTY, logo: `"${NASTY}` })).not.toContain("<img src=x");
  });
  test("the longest weekly email stays under the size where Gmail cuts it off", () => {
    const long = Array.from({ length: 30 }, (_, n) => ({ host: `a-rather-long-shop-name-${n}.example.com`, title: "The delivery price only shows up on the very last page of the checkout, after the address".repeat(2), severity: "critical" }));
    const mail = digestOf({ team: "Ann", moved: long.map((l, n) => ({ host: l.host, before: 80, after: 60, uuid: `u${n}` })), fresh: long, fixed: long })!;
    expect(mail.html).toContain("and 22 more");
    expect(Buffer.byteLength(mail.html)).toBeLessThan(100_000);
  });
});
