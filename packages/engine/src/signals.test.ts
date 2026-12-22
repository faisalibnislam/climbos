import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { completed, newVisit, signals, type Intent, type Run, type Subject, type Visit } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run, one = completed(base)[0]!, host = "https://scene.climbos.invalid";
/** Someone who stood on these pages, one step each, and said whether they would act. */
const visit = (id: string, intent: Intent, paths: string[] = ["/"]): Visit => ({ ...one, id, steps: paths.map((p) => ({ ...one.steps[0]!, stoppedAt: undefined, url: host + p })), interview: { ...one.interview!, intent } });
const run = (visits: Visit[], type?: Subject["type"]): Run => ({ ...base, setup: { ...base.setup, subject: type && { type, title: "plumber", files: [], fields: {} } }, visits });

describe("signals", () => {
  test("a website or page test counts who finished and who would act now, and nothing else", () => {
    const people = [visit("V01", "act_now"), visit("V02", "maybe_later"), visit("V03", "maybe_later"), visit("V04", "maybe_later")];
    for (const type of [undefined, "page"] as const) expect(signals(run(people, type))).toEqual({ people: 4, acted: 1 });
  });

  test("an email test adds who opened it, clicked a link and replied, each person once", () => {
    const people = [visit("V01", "act_now", ["/", "/email", "/email/link/1", "/email/link/2"]), visit("V02", "maybe_later", ["/", "/email", "/email/sent"]), visit("V03", "maybe_later", ["/", "/other/1"])];
    for (const type of ["newsletter", "coldEmail"] as const) expect(signals(run(people, type))).toEqual({ people: 3, acted: 1, opened: 2, clicked: 1, replied: 1 });
  });

  test("a search ad test adds who clicked the ad, and nothing about an inbox", () => {
    const people = [visit("V01", "act_now", ["/", "/ad/own", "/ad/own/site/1"]), visit("V02", "maybe_later", ["/", "/ad/2", "/result/3"])];
    expect(signals(run(people, "searchAd"))).toEqual({ people: 2, acted: 1, clicked: 1 });
  });

  test("a social ad or post adds who tapped through and who liked, commented or shared", () => {
    const people = [visit("V01", "act_now", ["/", "/own/like", "/own/share"]), visit("V02", "maybe_later", ["/", "/own/like"]), visit("V03", "maybe_later", ["/", "/ad/own"]), visit("V04", "maybe_later"), visit("V05", "maybe_later", ["/post/1"])];
    for (const type of ["socialAd", "socialPost"] as const) expect(signals(run(people, type))).toMatchObject({ people: 5, acted: 1, clicked: 1, engaged: 2 });
  });

  test("a banner test adds who clicked a banner, and a profile or a prototype adds nothing", () => {
    const people = [visit("V01", "act_now", ["/", "/ad/own/1", "/ad/own/2"]), visit("V02", "maybe_later", ["/ad/2"])];
    expect(signals(run(people, "banner"))).toMatchObject({ people: 2, acted: 1, clicked: 1 });
    for (const type of ["profile", "prototype"] as const) expect(signals(run(people, type))).toEqual({ people: 2, acted: 1 });
  });

  test("an ad, a post and banners add who counted and who did what decides, by person", () => {
    const as = (id: string, paths: string[], over: Partial<Visit> = {}): Visit => ({ ...visit(id, "maybe_later", paths), persona: { ...one.persona, id: `p-${id}` }, ...over });
    const people = [as("V01", ["/", "/own/like"]), as("V02", ["/", "/ad/own"]), as("V03", ["/"], { onScreen: true }), as("V04", ["/"], { onScreen: false }), as("V05", ["/", "/own/like"], { interview: undefined }), as("V06", ["/", "/ad/own/1"], { onScreen: false })];
    // V04 left before reaching it, and V05 never finished. V06 did something with it, so it was reached.
    const counted = ["p-V01", "p-V02", "p-V03", "p-V06"];
    expect(signals(run(people, "socialPost")).who).toEqual({ counted, did: ["p-V01"] });
    expect(signals(run(people, "socialAd")).who).toEqual({ counted, did: ["p-V02", "p-V06"] });
    expect(signals(run(people.map((v) => ({ ...v, onScreen: undefined })), "banner")).who).toEqual({ counted: ["p-V01", "p-V02", "p-V03", "p-V04", "p-V06"], did: ["p-V06"] });
    for (const type of [undefined, "page", "newsletter", "coldEmail", "searchAd", "profile", "prototype"] as const) expect(signals(run(people, type))).not.toHaveProperty("who");
  });

  test("only the first group's finished people count, and counting twice gives the same", () => {
    const quiet: Visit = { ...visit("V03", "act_now", ["/ad/own"]), interview: undefined }, stopped: Visit = { ...visit("V04", "act_now", ["/ad/own"]), status: { stopped: {} } };
    const r = run([visit("V01", "maybe_later", ["/ad/own"]), newVisit("V02", one.persona, "desktop"), quiet, stopped], "searchAd");
    r.confirm = { visits: [visit("C01", "act_now", ["/ad/own"])], findings: [] };
    const before = JSON.stringify(r);
    expect(signals(r)).toEqual({ people: 1, acted: 0, clicked: 1 });
    expect(signals(JSON.parse(before) as Run)).toEqual(signals(r));
    expect(JSON.stringify(r)).toBe(before);
    expect(signals(run([], "newsletter"))).toEqual({ people: 0, acted: 0, opened: 0, clicked: 0, replied: 0 });
  });
});
