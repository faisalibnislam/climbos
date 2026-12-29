// @vitest-environment happy-dom
// A test its own website turned away offers what really helps, and the sheet that takes the key shows it to nobody afterwards.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act } from "react";
import { newRun, personas, type Run, type Setup } from "@climbos/engine";
import { all, clear, click, draw, find, said } from "./dom.fixture";

vi.mock("server-only", () => ({}));
const went: string[] = [], at = { query: "" }, asked: { fn: string; args: Record<string, unknown> }[] = [], app = { role: "owner" }, has = { mac: false }, answers: Record<string, unknown> = {};
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(at.query), useRouter: () => ({ push: (to: string) => went.push(to), replace: (to: string) => went.push(to) }), usePathname: () => "/app/projects/shop.example" }));
vi.mock("@/lib/mac", async (whole) => ({ ...(await whole<object>()), useMac: () => has.mac, useMacInfo: () => null }));
vi.mock("./app", async (whole) => ({ ...(await whole<object>()), useApp: () => ({ team: "team", role: app.role, me: { user: {} } }) }));
vi.mock("@/lib/call", async (whole) => ({ ...(await whole<object>()), call: async (fn: string, args: Record<string, unknown>) => { asked.push({ fn, args }); return answers[fn]; }, useData: (fn: string, args: unknown) => ({ data: args ? answers[fn] : undefined, error: null }) }));
const { Unfinished } = await import("./test"), { SiteAccess, endingSoon, refusedWords, startOf } = await import("./site-access"), { draft } = await import("./app");

beforeEach(() => { went.length = 0; asked.length = 0; at.query = ""; app.role = "owner"; has.mac = false; for (const k of Object.keys(answers)) delete answers[k]; });
afterEach(clear);

const HOST = "shop.example", DAY = 86_400_000;
const info = (more: object = {}) => ({ uuid: "u", host: HOST, status: "failed", place: "cloud", mine: true, relation: null, side: 0, date: Date.UTC(2026, 11, 29), updatedAt: 1, name: null, filesGone: null, pair: null, ...more }) as never;
const failed = (refused?: Run["refused"]): Run => ({ ...newRun("u", { url: `https://${HOST}`, mode: "blind", task: "", devices: "mixed", personas: personas.slice(0, 3), signedIn: false, spendLimit: 5, visitorModel: "m", reportModel: "m", prepareModel: "m", parallelVisitors: 1 } as Setup), status: "failed", failure: "The website didn’t open. It showed a check for robots instead of the page.", refused });
const shown = async (refused?: Run["refused"], more: object = {}) => { const again = vi.fn(() => { draft.now = { ...draft.now, address: `https://${HOST}`, place: undefined }; }); await draw(<Unfinished run={failed(refused)} info={info(more)} again={() => {}} testAgain={again} />); return all("button").map((b) => b.textContent); };

describe("a test its own website turned away", () => {
  test("in the web app offers access, for the address that refused, and never names the Mac app", async () => {
    expect(await shown({ host: `www.${HOST}`, shop: true })).toEqual(["Give climbOS access to this site", "Test again"]);
    expect(said()).toContain(`www.${HOST} kept climbOS out with a check for robots, so nobody could visit.`); expect(said()).not.toMatch(/\bMac\b/);
    await click("button", "Give climbOS access to this site");
    expect(went).toEqual([`/app/projects/${HOST}?access=shopify&at=www.${HOST}`]);
  });
  test("in the Mac app offers a test on this Mac first, which starts New test with this Mac chosen", async () => {
    has.mac = true;
    expect((await shown({ host: HOST })).slice(0, 2)).toEqual(["Test on this Mac", "Give climbOS access to this site"]);
    await click("button", "Test on this Mac"); expect(draft.now.place).toBe("mac");
    // It was on this Mac already.
    expect(await shown({ host: HOST }, { place: "mac" })).not.toContain("Test on this Mac");
  });
  test("tells a member who can help, and a viewer isn't offered a test", async () => {
    app.role = "member"; expect(await shown({ host: HOST })).toEqual(["Test again"]); expect(said()).toContain("An owner or admin of your team can give climbOS access to it.");
    app.role = "viewer"; has.mac = true; expect(await shown({ host: HOST })).toEqual([]);
  });
  test("says what became of a key that was set", async () => {
    expect(refusedWords({ host: HOST, key: HOST })).toBe(`${HOST} still kept climbOS out, although the access set up for it was sent. It may have ended or not match.`);
    expect(refusedWords({ host: HOST, key: `www.${HOST}` })).toBe(`The visit ended up on ${HOST}, but the access set up is for www.${HOST}, so nobody could visit.`);
  });
  test("one that led to another website offers a test of that one, since a key here couldn't be for it", async () => {
    expect(await shown({ host: "brand.example" })).toEqual(["Test brand.example", "Test again"]);
    await click("button", "Test brand.example"); expect(draft.now.address).toBe("https://brand.example");
  });
  test("any other failure stays as it was", async () => { expect(await shown()).toEqual(["Test again"]); expect(said()).toContain("This test didn’t finish"); });
});

describe("the sheet", () => {
  const input = 'sig1=("@authority" "signature-agent");created=1;expires=4000000000;keyid="k";tag="web-bot-auth"', signature = "sig1=:c2VjcmV0:", box = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const paste = async (label: string, text: string) => { await act(async () => { const e = new Event("paste", { bubbles: true, cancelable: true }); Object.assign(e, { clipboardData: { getData: () => text } }); box(label).dispatchEvent(e); }); };
  test("pulls a pasted block apart, sends the three for the address chosen, and starts with what the failed test knew", async () => {
    answers["passes.get"] = null;
    await draw(<SiteAccess host={HOST} start={startOf(new URLSearchParams(`access=shopify&at=www.${HOST}`))!} onClose={() => {}} />);
    expect(said()).toContain("Crawler access"); expect((find("button", "Save") as HTMLButtonElement).disabled).toBe(true);
    await paste("Signature-Input", `Signature-Input: ${input}\nSignature: ${signature}\nSignature-Agent: "https://shopify.com"`);
    expect([box("Signature-Input").value, box("Signature").value, box("Signature-Agent").value]).toEqual([input, signature, '"https://shopify.com"']);
    await click("button", "Save");
    expect(asked).toEqual([{ fn: "passes.setShopify", args: { team: "team", host: HOST, at: `www.${HOST}`, input, signature, agent: '"https://shopify.com"' } }]);
  });
  test("a key for another firewall is shown once, with the rule to paste", async () => {
    answers["passes.get"] = null; answers["passes.make"] = { name: "x-climbos-access", value: "made-up" };
    await draw(<SiteAccess host={HOST} start={{ runs: "firewall" }} onClose={() => {}} />);
    await click("button", "Make the key");
    expect(said()).toContain(`http.host eq "${HOST}" and any(http.request.headers["x-climbos-access"][*] eq "made-up")`); expect(said()).toContain("won’t show it again");
    answers["passes.get"] = { kind: "header", at: HOST, by: "Ann", savedAt: 0, endsAt: null, tried: null };
    await click("button", "I’ve copied it");
    expect(said()).toContain("Key for your firewall"); expect(said()).not.toContain("made-up");
  });
  test("says who set it, when it ends and what the check found; a member sees that and changes nothing", async () => {
    answers["passes.get"] = { kind: "shopify", at: HOST, by: "Ann", savedAt: Date.UTC(2026, 11, 29, 12), endsAt: Date.UTC(2027, 1, 10, 12), tried: null }; answers["passes.check"] = { got: false, why: "It still showed a check for robots." };
    await draw(<SiteAccess host={HOST} onClose={() => {}} />);
    expect(said()).toContain("Set by Ann on Dec 29, 2026. Ends on Feb 10, 2027"); expect(said()).toContain("Not checked yet");
    await click("button", "Check it now"); expect(asked[0]).toEqual({ fn: "passes.check", args: { team: "team", host: HOST } }); expect(said()).toContain("It still showed a check for robots.");
    await clear(); app.role = "member"; await draw(<SiteAccess host={HOST} onClose={() => {}} />);
    expect(said()).toContain("Set by Ann"); expect(all("button").map((b) => b.textContent)).toEqual(["Close"]);
  });
  test("the project says a week before it ends, and after", () => {
    const now = Date.UTC(2027, 0, 11, 12);
    expect(endingSoon(null, now)).toBeNull(); expect(endingSoon({ at: HOST, endsAt: null }, now)).toBeNull(); expect(endingSoon({ at: HOST, endsAt: now + 8 * DAY }, now)).toBeNull();
    expect(endingSoon({ at: HOST, endsAt: now + 6 * DAY }, now)).toBe(`climbOS’s access to ${HOST} ends on Jan 17, 2027. Make a new signature in Shopify before then.`);
    expect(endingSoon({ at: HOST, endsAt: now - DAY }, now)).toMatch(/ended on Jan 10, 2027/);
  });
});
