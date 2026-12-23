// The report of an email test: what readers did in the inbox, in readers' words. A website's report doesn't change by a byte.
import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { createHash } from "node:crypto";
import { method, overview, partTitle, partTitles, reportHtml, reportWords, slidesHtml, type Run, type Visit } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run;
const host = "https://scene.climbos.invalid";
/** Where each of the six example people went in the inbox: four of the five who finish open it (reporting spam opens it first), and the sixth fails. */
const PATHS = [["/", "/email", ["/email/reply", "Send"]], ["/", "/other/2"], ["/", "/email", "/email/unsubscribe/1"], ["/", "/email", "/email/link/1"], ["/", "/email/spam"], ["/"]] as const;

/** The words people wrote stay as they were; only what the report says around them is checked. */
const scrub = <T>(x: T): T => JSON.parse(JSON.stringify(x), (_k, v: unknown) => (typeof v === "string" && !/^https?:/.test(v) ? v.replace(/visitor/gi, "person").replace(/\bsites?\b/gi, "place") : v)) as T;
const mail = (type: "newsletter" | "coldEmail", quick = false): Run => {
  const r = scrub(structuredClone(base));
  r.setup = { ...r.setup, url: `${host}/`, subject: { type, title: "Spring news", files: [], fields: {} }, ...(quick ? { quick: true } : {}) };
  r.visits = r.visits.map((v, i): Visit => ({ ...v, steps: PATHS[i % PATHS.length]!.map((p, n) => ({ ...v.steps[n % v.steps.length]!, index: n, url: host + (typeof p === "string" ? p : p[0]), ...(typeof p === "string" ? {} : { stoppedAt: p[1] }) })) }));
  return r;
};
/** The text a person reads, without tags, styles or addresses. */
const words = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the export of an email test", () => {
  test("has an In the inbox section with every row and the caveat", () => {
    const html = reportHtml(mail("newsletter"));
    expect(html).toContain(`<h2>In the inbox</h2>`);
    const part = html.slice(html.indexOf("<h2>In the inbox</h2>"));
    expect(part).toContain("5 readers saw it among 8 other emails.");
    expect(part).toMatch(/<span>Opened it<\/span>.*?<b>4<\/b>/);
    expect(part).toMatch(/<span>Left it unopened<\/span>.*?<b>1<\/b>/);
    expect(part).toMatch(/<span>Started a reply<\/span>.*?<b>1<\/b>/);
    expect(part).toMatch(/<span>Clicked a link<\/span>.*?<b>1<\/b>/);
    expect(part).toMatch(/<span>Unsubscribed<\/span>.*?<b>1<\/b>/);
    expect(part).toMatch(/<span>Reported spam<\/span>.*?<b>1<\/b>/);
    expect(part).toContain("They don’t predict open, click or reply rates.");
  });
  test("a quick check has it too", () => {
    expect(reportHtml(mail("coldEmail", true))).toContain(`<h2>In the inbox</h2>`);
  });
  test("speaks of readers and the email, never of visitors or a site", () => {
    for (const type of ["newsletter", "coldEmail"] as const) {
      for (const html of [reportHtml(mail(type)), reportHtml(mail(type), { pdf: true }), overview(mail(type)), reportHtml(mail(type, true))]) {
        const text = words(html);
        expect(text).not.toMatch(/visitor/i);
        expect(text).not.toMatch(/\bsites?\b/i);
      }
    }
  });
  test("the slides speak of readers too", () => {
    for (const type of ["newsletter", "coldEmail"] as const) {
      const text = words(slidesHtml(mail(type)));
      expect(text).toMatch(/of 5 readers/);
      expect(text).not.toMatch(/visitor/i);
    }
    expect(words(slidesHtml(base))).toMatch(/of 5 visitors/);
  });
  test("counts inbox facts at a glance, never website ones", () => {
    for (const type of ["newsletter", "coldEmail"] as const) {
      for (const html of [reportHtml(mail(type)), reportHtml(mail(type), { pdf: true }), overview(mail(type)), reportHtml(mail(type, true))]) {
        const text = words(html);
        expect(text).not.toMatch(/pages seen, on average/i);
        expect(text).not.toMatch(/final button|last button/i);
      }
      const glance = words(overview(mail(type)));
      expect(glance).toContain("other emails opened, on average");
      expect(glance).toMatch(/pressed Send on a reply 1 of 5/);
    }
    expect(method(mail("newsletter")).join(" ")).toContain("stopped every Send button, so no email was sent.");
  });
  test("names the readers' part in readers' words", () => {
    expect(partTitle("visitors", reportWords(mail("newsletter")).People)).toBe("Readers and their steps");
    expect(partTitle("visitors")).toBe("Visitors and their steps");
    expect(partTitle("visitors", reportWords(base).People)).toBe(partTitles.visitors);
    expect(partTitle("findings", "Readers")).toBe(partTitles.findings);
  });
  test("says how it was made in readers' words", () => {
    const said = method(mail("newsletter")).join(" ");
    expect(said).toContain("5 of 6 readers finished.");
    expect(said).not.toMatch(/visitor|Pages ran/i);
  });
});

describe("a website's export", () => {
  test("has no inbox section and is byte for byte the same", () => {
    const html = reportHtml(base);
    expect(html).not.toContain("In the inbox");
    const text = words(overview(base));
    expect(text).toContain("pages seen, on average");
    expect(text).toContain("pressed a final button, such as Sign up");
    expect(createHash("sha256").update(html).digest("hex")).toBe("0fecf8c573b8586f9236ad2290683cf47a4055af23d046717c9b4d7b7ec1a5ae");
  });
});
