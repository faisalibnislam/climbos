// A link that leads nowhere is measured by the study itself, so the report has it whoever pressed it, and an old problem with it isn't called gone while it still fails.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as E.Run, signal = new AbortController().signal;
const STORE = "https://apps.example/search?term=Pots", link = (href: string, text = "", nav = false): E.Link => ({ href, text, nav });

describe("links that lead nowhere", () => {
  const links = [link(`${STORE}#top`, "App Store"), link(STORE, " App  Store "), link(STORE, "Get it"), link("https://a.example/ok", "Fine"), link("https://a.example/gone")];
  it("keeps where each leads, what the button says and how many there are, the most met first", () => {
    expect(E.deadLinks(links, [{ url: "https://a.example/gone", status: 410 }, { url: STORE, status: 404 }, { url: "https://a.example/ok", status: 200 }], "https://a.example/")).toEqual([
      { url: STORE, status: 404, text: "App Store", count: 3 }, { url: "https://a.example/gone", status: 410, text: "", count: 1 }]);
  });
  it("says nothing of a site that only refuses to be asked", () => expect(E.deadLinks([link(STORE)], [{ url: STORE, status: 403 }])).toEqual([]));
});

describe("what the report's writer is told", () => {
  const old = (title: string, detail = "It opens a page that can’t be found."): E.Run => { const r = structuredClone(base); r.analysis!.findings = [{ ...r.analysis!.findings[0]!, id: "F1", title, detail }]; return r; };
  const write = async (dead: E.DeadLink[] | undefined, previous?: E.Run) => {
    const asked: E.Request[] = [], run = structuredClone(base); run.audit = { ...run.audit!, ...(dead ? { dead } : {}) };
    const draft = { headline: "H", summary: "S", understood: [], features: [], findings: [], strengths: [], group_notes: [], earlier: [{ number: 1, still_present: false }], check_with_people: [], stops: { wants: "going further", reasons: [], study: [], found_at: [] } };
    const brain = { send: async (r: E.Request) => { asked.push(r); return { content: [{ type: "text", text: JSON.stringify(draft) }], stopReason: "end_turn" }; } } as unknown as E.Brain;
    const a = await new E.Analyst(brain, "claude-opus-5-5", signal).analyse(run, run.site!, run.audit!, previous?.analysis);
    return { said: JSON.stringify(asked[0]), a };
  };
  const dead = [{ url: STORE, status: 404, text: "App Store", count: 3 }];
  it("names each one", async () => {
    const { said } = await write(dead);
    expect(said).toContain(`“App Store”, in 3 places, leads to ${STORE} (404)`);
    expect(said).toContain("LINKS THAT LEAD NOWHERE");
  });
  it("is as it was when every link works", async () => { for (const none of [undefined, []]) expect((await write(none)).said).not.toContain("LINKS THAT LEAD NOWHERE"); });
  it("an old problem with a link that still fails is still there, whatever the writer says", async () => {
    expect((await write(dead, old("App Store button leads to an error page"))).a.earlier).toEqual([{ title: "App Store button leads to an error page", stillPresent: true }]);
  });
  it("another old problem that only names the button is left to the writer", async () => {
    expect((await write(dead, old("App Store badge is hard to see", "It is pale."))).a.earlier[0]!.stillPresent).toBe(false);
  });
  it("and so is one with a link that works again", async () => { expect((await write([], old("App Store button leads to an error page"))).a.earlier[0]!.stillPresent).toBe(false); });
});

it("a visitor who has made up their mind presses the button before leaving, and only on a website", () => {
  const says = "they press the button for it before they leave";
  expect(E.kindOf({}).study).toContain(says);
  for (const type of ["page", "newsletter", "searchAd", "deck"] as const) expect(E.kindOf({ subject: { type } as E.Subject }).study).not.toContain(says);
});
