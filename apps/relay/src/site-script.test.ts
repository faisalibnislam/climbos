// climbos-site.js in a browser (jsdom): consent gating (strict and not,
// banner and external), Do Not Track and Global Privacy Control, what is
// stored, payload shapes (page views, time on page, forms, tagged clicks,
// click ids) and the size budget.
import { gzipSync } from "node:zlib";
import { JSDOM } from "jsdom";
import { beforeEach, describe, expect, it } from "vitest";
import { renderScript, type SiteConfig } from "./site";

// A fresh browser per page load (each script load adds its listeners to its own window).
const KEY = "cs_" + "1".repeat(32);
type Sent = { a?: string; e: Record<string, unknown>[] };
let sent: Sent[] = [];
let clock = 1_000_000;
let dom: JSDOM;
let store: Record<string, string> = {};
let path = "/pricing";
let nav: Record<string, unknown> = {};

function load(cfg: Partial<SiteConfig> = {}, before?: (w: Window & typeof globalThis) => void) {
  dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { url: `https://www.example.com${path}`, runScripts: "outside-only" });
  const w = dom.window as unknown as Window & typeof globalThis;
  for (const [k, v] of Object.entries(store)) w.localStorage.setItem(k, v);
  w.Date.now = () => clock;
  Object.defineProperty(w.navigator, "sendBeacon", {
    value: (url: string, body: string) => {
      expect(url).toBe(`https://sync.climbos.app/v1/sites/${KEY}/collect`);
      sent.push(JSON.parse(body) as Sent);
      return true;
    },
  });
  for (const [k, v] of Object.entries(nav)) Object.defineProperty(w.navigator, k, { value: v, configurable: true });
  before?.(w);
  w.eval(renderScript(KEY, { domains: ["example.com"], consent: "banner", strict: true, ...cfg }, "https://sync.climbos.app"));
}
/** localStorage of the open page, carried to the next load (as a browser would). */
const saved = () => {
  const ls = dom.window.localStorage;
  const out: Record<string, string> = {};
  for (let i = 0; i < ls.length; i++) out[ls.key(i)!] = ls.getItem(ls.key(i)!)!;
  store = out;
  return out;
};
const doc = () => dom.window.document;
const api = () => (dom.window as unknown as { climbos: { consent(v: boolean): void; identify(e: string, f?: string): void } }).climbos;
const banner = () => doc().querySelector("[data-climbos-banner]");
const button = (label: string) => [...(banner()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === label) as HTMLButtonElement;
const events = () => sent.flatMap((s) => s.e.map((e) => ({ ...e, a: s.a })));
const setVisibility = (v: "visible" | "hidden") => {
  Object.defineProperty(doc(), "visibilityState", { value: v, configurable: true });
  doc().dispatchEvent(new dom.window.Event("visibilitychange"));
};
const body = (html: string) => doc().body.insertAdjacentHTML("afterbegin", html);

beforeEach(() => {
  sent = [];
  clock = 1_000_000;
  store = {};
  path = "/pricing";
  nav = {};
});

describe("before consent", () => {
  it("strict (default): sends and stores nothing, and shows the banner", () => {
    load();
    expect(sent).toEqual([]);
    expect(saved()).toEqual({});
    expect(banner()).not.toBeNull();
    expect(banner()!.textContent).toContain("May we remember your visits");
  });

  it("not strict: one anonymous page view, without an id, and nothing stored", () => {
    path = "/pricing?climbos_cid=0123456789abcdef01234567";
    load({ strict: false });
    expect(sent).toEqual([{ e: [{ t: "pv", p: "/pricing" }] }]);
    expect(saved()).toEqual({});
  });

  it("external mode shows no banner and waits for climbos.consent(true)", () => {
    load({ consent: "external" });
    expect(banner()).toBeNull();
    expect(sent).toEqual([]);
    api().consent(true);
    expect(events()).toMatchObject([{ t: "pv", p: "/pricing" }]);
  });

  it("takes consent calls queued by the snippet before the script loaded", () => {
    load({ consent: "external" }, (w) => ((w as unknown as { climbos: unknown }).climbos = { q: [true], consent() {} }));
    expect(events()).toHaveLength(1);
    expect(events()[0]!.a).toMatch(/^[a-z0-9]{20}$/);
  });
});

describe("consent", () => {
  it("Accept: a random first-party id, then page views with it", () => {
    load();
    button("Accept").click();
    expect(banner()).toBeNull();
    const id = saved()["climbos:id"]!;
    expect(id).toMatch(/^[a-z0-9]{20}$/);
    expect(saved()["climbos:c"]).toBe("1");
    expect(sent).toEqual([{ a: id, e: [{ t: "pv", p: "/pricing" }] }]);
    // The next page load remembers the choice and the id.
    sent = [];
    load();
    expect(banner()).toBeNull();
    expect(sent).toEqual([{ a: id, e: [{ t: "pv", p: "/pricing" }] }]);
  });

  it("Decline: remembers only the refusal and sends nothing", () => {
    load();
    button("Decline").click();
    expect(sent).toEqual([]);
    expect(saved()).toEqual({ "climbos:c": "0" });
    load();
    expect(banner()).toBeNull();
    expect(sent).toEqual([]);
  });

  it("withdrawing consent forgets the id and stops sending", () => {
    load();
    button("Accept").click();
    api().consent(false);
    expect(saved()["climbos:id"]).toBeUndefined();
    sent = [];
    body('<a data-climbos-cta="Pricing CTA">Go</a>');
    (doc().querySelector("a") as HTMLAnchorElement).click();
    expect(sent).toEqual([]);
  });

  for (const [name, set] of [
    ["Do Not Track", () => (nav = { doNotTrack: "1" })],
    ["Global Privacy Control", () => (nav = { globalPrivacyControl: true })],
  ] as const) {
    it(`${name}: no banner, nothing sent or stored, consent ignored`, () => {
      set();
      load({ strict: false });
      expect(banner()).toBeNull();
      api().consent(true);
      expect(sent).toEqual([]);
      expect(saved()).toEqual({});
    });
  }
});

describe("payloads after consent", () => {
  it("click id from an outreach link: sent once, removed from the address bar", () => {
    path = "/pricing?climbos_cid=0123456789abcdef01234567&plan=pro";
    load();
    expect(dom.window.location.search).toBe("?plan=pro");
    expect(sent).toEqual([]);
    button("Accept").click();
    expect(events()[0]).toMatchObject({ t: "pv", p: "/pricing", cid: "0123456789abcdef01234567" });
    dom.window.history.pushState(null, "", "/docs");
    expect(events()[1]).toMatchObject({ t: "pv", p: "/docs" });
    expect(events()[1]!.cid).toBeUndefined();
  });

  it("time on page when the page is hidden, and a page view per navigation", () => {
    load();
    button("Accept").click();
    clock += 42_000;
    setVisibility("hidden");
    expect(events()[1]).toMatchObject({ t: "lv", p: "/pricing", ms: 42_000 });
    setVisibility("visible");
    clock += 500;
    dom.window.history.pushState(null, "", "/demo");
    expect(events().map((e) => e.t)).toEqual(["pv", "lv", "pv"]);
  });

  it("a form with an email field: the email and the form's name only", () => {
    load();
    body('<form name="Book a demo"><input name="company" value="Acme"><input type="email" value=" jo@acme.test "><input type="password" value="hunter2"></form>');
    button("Accept").click();
    doc().querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
    const fm = events().find((e) => e.t === "fm")!;
    expect(fm).toEqual({ t: "fm", p: "/pricing", em: "jo@acme.test", l: "Book a demo", a: saved()["climbos:id"] });
    expect(JSON.stringify(sent)).not.toContain("hunter2");
    expect(JSON.stringify(sent)).not.toContain("Acme");
  });

  it("forms without an email, or marked to ignore, send nothing", () => {
    load();
    body('<form id="search"><input name="q" value="x"></form><form data-climbos-ignore><input type="email" value="jo@acme.test"></form>');
    button("Accept").click();
    sent = [];
    for (const f of doc().querySelectorAll("form")) f.dispatchEvent(new dom.window.Event("submit", { bubbles: true }));
    expect(sent).toEqual([]);
  });

  it("tagged calls to action, and identify() for forms in other tools", () => {
    load();
    body('<button data-climbos-cta="Start trial"><span>Start</span></button>');
    button("Accept").click();
    (doc().querySelector("span") as HTMLElement).click();
    api().identify("Jo@Acme.test", "HubSpot demo");
    api().identify("not an email");
    expect(events().slice(1)).toMatchObject([
      { t: "ct", p: "/pricing", l: "Start trial" },
      { t: "fm", p: "/pricing", em: "Jo@Acme.test", l: "HubSpot demo" },
    ]);
  });
});

it("stays under 3 KB gzipped", () => {
  const js = renderScript(KEY, { domains: ["example.com"], consent: "banner", strict: true, policyUrl: "https://example.com/privacy" }, "https://sync.climbos.app");
  expect(gzipSync(js, { level: 9 }).length).toBeLessThan(3 * 1024);
});
