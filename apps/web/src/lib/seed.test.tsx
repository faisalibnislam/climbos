// @vitest-environment happy-dom
// Answers that came with the page are used instead of asking again.
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clear, draw, said } from "@/screens/dom.fixture";
import { first, seed, useData } from "./call";
const asked = vi.fn();
beforeEach(() => { asked.mockReset(); vi.stubGlobal("fetch", async (_: string, o: { body: string }) => { asked(JSON.parse(o.body).fn); return Response.json({ value: { name: "from the browser" } }); }); });
afterEach(async () => { await clear(); vi.unstubAllGlobals(); });
let n = 0; const team = () => `t${n++}` as never;
const Name = ({ team: t }: { team: never }) => { const { data } = useData("teams.get", { team: t }); return <p>{data?.name ?? "waiting"}</p>; };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

test("an answer on its way is waited for, and nothing is asked twice", async () => {
  const t = team(); let go = (_: unknown) => {}; seed([{ fn: "teams.get", args: { team: t }, value: new Promise((r) => { go = r as never; }) }]);
  await draw(<Name team={t} />); await settle(); expect(said()).toContain("waiting");
  await act(async () => go({ value: { name: "with the page" } })); await settle();
  expect(said()).toContain("with the page"); expect(asked).not.toHaveBeenCalled();
});
test("one that failed on the server is asked by the browser", async () => {
  const t = team(); seed([{ fn: "teams.get", args: { team: t }, value: Promise.resolve(null) }]);
  await draw(<Name team={t} />); await settle(); expect(said()).toContain("from the browser"); expect(asked).toHaveBeenCalledTimes(1);
});
test("a late one never replaces what the browser has since asked for", async () => {
  const t = team(); await draw(<Name team={t} />); await settle(); expect(said()).toContain("from the browser");
  seed([{ fn: "teams.get", args: { team: t }, value: Promise.resolve({ value: { name: "old" } } as never) }]); await settle();
  expect(said()).toContain("from the browser");
});
test("a screen that keeps its own copy takes the page's answer once, and asks after that", async () => {
  const t = team(); seed([{ fn: "teams.get", args: { team: t }, value: Promise.resolve({ value: { name: "with the page" } } as never) }]);
  expect((await first("teams.get", { team: t })).name).toBe("with the page"); expect(asked).not.toHaveBeenCalled();
  const other = team(); expect((await first("teams.get", { team: other })).name).toBe("from the browser");
});
/** What React hands over for a promise the server sends along: it can be waited for, and its `then` gives nothing back. */
const sent = (settle: (ok: (v: unknown) => void, no: (e: unknown) => void) => void) => Object.assign(Object.create(Promise.prototype), { then: (ok: (v: unknown) => void, no: (e: unknown) => void) => { settle((v) => ok?.(v), (e) => no?.(e)); } }) as Promise<never>;
test("React's own kind of promise works as well, also when it fails", async () => {
  const good = team(), bad = team();
  seed([{ fn: "teams.get", args: { team: good }, value: sent((ok) => setTimeout(() => ok({ value: { name: "with the page" } }), 5)) }, { fn: "teams.get", args: { team: bad }, value: sent((_, no) => setTimeout(() => no(new Error("cut off")), 5)) }]);
  await draw(<><Name team={good} /><Name team={bad} /></>); await settle(); await settle();
  expect(said()).toContain("with the page"); expect(said()).toContain("from the browser"); expect(asked).toHaveBeenCalledTimes(1);
});
