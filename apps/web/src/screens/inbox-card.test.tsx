// The overview card of an email test: what readers did in the inbox, and who opened it first.
import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { overview, type Run, type Visit } from "@climbos/engine";
import { InboxCard } from "./inbox-card";

const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const host = "https://scene.climbos.invalid";
/** The first four people, who all finished: Robert opens it at his fourth step, Carlos at his second, and Robert unsubscribes. */
const PATHS = [["/", "/other/1"], ["/", "/", "/", "/email", "/email/unsubscribe/2"], ["/"], ["/", "/email", "/email/link/1"]];
const mail = (): Run => ({
  ...example.run,
  setup: { ...example.run.setup, subject: { type: "newsletter", title: "Spring news", files: [], fields: {} } },
  visits: example.run.visits.slice(0, 4).map((v, i): Visit => ({ ...v, steps: PATHS[i]!.map((p, n) => ({ ...v.steps[0]!, index: n, url: host + p })) })),
});
/** What a person reads, without tags. */
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the inbox card", () => {
  test("counts each action out of everyone who finished", () => {
    const said = text(renderToStaticMarkup(<InboxCard run={mail()} />));
    expect(said).toContain("In the inbox");
    expect(said).toContain("4 readers saw it among 8 other emails.");
    expect(said).toMatch(/Opened it 2 of 4/);
    expect(said).toMatch(/Left it unopened 2 of 4/);
    expect(said).toMatch(/Replied 0 of 4/);
    expect(said).toMatch(/Deleted it 0 of 4/);
    // Only said when someone did: a reply that was begun and left.
    expect(said).not.toContain("Began a reply");
    expect(said).toMatch(/Reported spam 0 of 4/);
    expect(said).toMatch(/Clicked a link 1 of 4/);
    expect(said).toMatch(/Unsubscribed 1 of 4/);
    // The hero above already says what simulated readers can't tell.
    expect(said).not.toContain("They don’t predict open, click or reply rates.");
  });
  test("a quick check's overview has a verdict header to place the card after", () => {
    expect(overview({ ...mail(), setup: { ...mail().setup, quick: true } })).toContain("</header>");
  });
  test("shows who opened it, first opener first", () => {
    const said = text(renderToStaticMarkup(<InboxCard run={mail()} />));
    expect(said).toContain("Who opened it");
    const carlos = said.indexOf("Carlos Mendoza"), robert = said.indexOf("Robert Hayes");
    expect(carlos).toBeGreaterThan(-1);
    expect(robert).toBeGreaterThan(carlos);
    expect(said).not.toContain("Maya Thompson");
  });
  test("a website run has no card", () => {
    expect(renderToStaticMarkup(<InboxCard run={example.run} />)).toBe("");
  });
});
