// A whole campaign in the runner: a later step is played only by the people who went on from the step before it, as the cloud hands that step over.
import { everyVisit, newRun, type Run, type Setup, type Step, type Subject, type Visit } from "@climbos/engine";
import { SCENE_URL } from "@climbos/scenes";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startProxy, type Proxy } from "../src/net.ts";
import { desktop, leave, play, setupFor } from "./play.ts";
import { interviewAnswer, server, site } from "./site.ts";

let proxy: Proxy, web: Awaited<ReturnType<typeof server>>;
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); web = await server(site); });
afterAll(async () => { web.close(); await proxy.close(); });

const home = SCENE_URL.replace(/\/$/, ""), people = desktop.slice(0, 5), words = "Your bike, fixed at your door.";
const social: Subject = { type: "socialAd", title: "", text: words, files: [], fields: { feed: "photo", name: "Larkfield Bikes", headline: "Repairs from home", finalUrl: "https://larkfield.example/", seed: "one" } };
/** A finished side: each person's situation, the pages they opened and whether they pressed the final button. */
const side = (setup: Setup, each: (n: number) => { urls: string[]; pressed?: string }): Run => ({
  ...newRun("0D9F2C4E-1111-4222-8333-000000000009", setup),
  visits: everyVisit(setup).map((v, i): Visit => { const { urls, pressed } = each(i); return { ...v, situation: `Your chain fell off, number ${i + 1}.`, status: { finished: {} }, interview: { ...interviewAnswer, intent: "no" } as unknown as Visit["interview"], steps: urls.map((url, k) => ({ url, ...(pressed && k === urls.length - 1 ? { stoppedAt: pressed } : {}) }) as Step) }; }),
});
const told = (asked: { schema?: unknown; messages: unknown[] }[]) => asked.filter((r) => !r.schema && r.messages.length === 1).map((r) => JSON.stringify(r.messages[0]));

test("the page after a social ad is played only by the people who tapped it, who know the post", async () => {
  const before = side(setupFor(social, people, { mode: "motivation" }), (n) => ({ urls: [`${home}/`, ...(n === 1 || n === 3 ? [`${home}/ad/own`] : [])] }));
  const { run, asked } = await play(proxy, setupFor(undefined, people, { url: web.base, mode: "motivation", confirm: { personas: desktop.slice(5, 7) } }), { before, script: [leave] });
  expect([run.status, run.failure]).toEqual(["finished", undefined]);
  expect(run.visits.map((v) => [v.id, v.persona.id])).toEqual([["V01", people[1]!.id], ["V02", people[3]!.id]]);
  // A second group never came this way.
  expect(run.confirm).toBeUndefined();
  const first = told(asked);
  expect(first).toHaveLength(2);
  for (const [i, n] of [2, 4].entries()) { expect(first[i]).toContain(`Your chain fell off, number ${n}. You were scrolling`); expect(first[i]).toContain(words); }
}, 90_000);

test("the emails of a campaign are read only by the person who signed up on the page", async () => {
  const email = (n: number) => new TextEncoder().encode(`From: Ada <ada@larkfield.example>\r\nSubject: Email ${n}\r\nContent-Type: text/html\r\n\r\n<p>Hello from day ${n}</p>`);
  const sequence: Subject = { type: "sequence", title: "", files: [1, 2].map((n) => ({ name: `${n}.eml`, mime: "message/rfc822", size: 1, asset: `e${n}` })), fields: { gaps: "0,2", brand: "Larkfield Bikes", seed: "one" } };
  const page = setupFor(undefined, people.slice(0, 3), { url: "https://larkfield.example/", mode: "motivation" });
  const before = side(page, (n) => ({ urls: [page.url], pressed: n === 2 ? "Sign up" : undefined }));
  const { run, asked, pages } = await play(proxy, setupFor(sequence, people.slice(0, 3)), { before, assets: { e1: email(1), e2: email(2) }, script: [leave] });
  expect([run.status, run.failure]).toEqual(["finished", undefined]);
  expect(run.visits.map((v) => [v.id, v.persona.id])).toEqual([["V01", people[2]!.id]]);
  expect(told(asked).join()).toContain("Your chain fell off, number 3. You saw an ad from Larkfield Bikes, opened its page and signed up there with “Sign up”. What you signed up for, as you understood it: “");
  expect([pages[0]!.includes("Email 1"), pages[0]!.includes("Email 2"), pages[1]!.includes("Email 2")]).toEqual([true, false, true]);
}, 90_000);
