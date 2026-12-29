import { afterEach, describe, expect, it, vi } from "vitest";
import { authChecks, orgDomain, type Dns } from "../src/auth.ts";
import type { Email } from "../src/index.ts";

const mk = (o: Partial<Email> = {}): Email => ({
  subject: "Hi", preview: "", fromName: "Ada", fromAddress: "ada@news.example.com", replyTo: null, html: "<p>x</p>", text: null, source: "eml",
  parts: { html: true, text: false }, dkim: [], listUnsubscribe: null, listUnsubscribePost: null, authResults: [], inline: [], size: 10, droppedInline: 0, htmlCut: false, ...o,
});
type Ans = string[] | Error;
type Mx = { exchange: string; priority: number }[] | Error;
// A fake resolver: names missing from the maps answer [] (no such record). Every lookup is logged.
const fake = (txt: Record<string, Ans> = {}, mx: Record<string, Mx> = {}, hosts?: Record<string, Ans>) => {
  const calls: string[] = [];
  const dns: Dns = {
    async txt(n) { calls.push("txt " + n); const a = txt[n] ?? []; if (a instanceof Error) throw a; return a; },
    async mx(n) { calls.push("mx " + n); const a = mx[n] ?? []; if (a instanceof Error) throw a; return a; },
    ...(hosts ? { async a(n: string) { calls.push("a " + n); const a = hosts[n] ?? []; if (a instanceof Error) throw a; return a; } } : {}),
  };
  return { dns, calls };
};
const run = (e: Email, dns: Dns, type: "newsletter" | "coldEmail" = "newsletter") => authChecks(e, { dns, type });
const get = async (e: Email, dns: Dns, id: string) => (await run(e, dns)).find((c) => c.id === id)!;
afterEach(() => vi.useRealTimers());

describe("orgDomain", () => {
  it("takes two labels, three under co.uk, lower-cased and punycoded", () => {
    expect(orgDomain("Mail.Example.COM")).toBe("example.com");
    expect(orgDomain("news.shop.co.uk")).toBe("shop.co.uk");
    expect(orgDomain("bücher.example")).toBe("xn--bcher-kva.example");
    expect(orgDomain("example.com")).toBe("example.com");
  });
});

describe("shape", () => {
  it("gives four checks in the sending area with weights 3, 3, 3, 2", async () => {
    const cs = await run(mk(), fake().dns);
    expect(cs.map((c) => [c.id, c.area, c.weight])).toEqual([["spf", "sending", 3], ["dkim", "sending", 3], ["dmarc", "sending", 3], ["mx", "sending", 2]]);
  });
});

describe("where SPF is looked up (E23)", () => {
  it("at the address bounces go to, which is what receivers check, when the .eml names one", async () => {
    const f = fake({ "bounce.mailer.example": ["v=spf1 ip4:1.2.3.4 -all"] }), c = await get(mk({ returnPath: "b-123@bounce.mailer.example" }), f.dns, "spf");
    expect([c.result, f.calls.includes("txt bounce.mailer.example")]).toEqual(["pass", true]);
    expect(c.detail).toContain("bounce.mailer.example");
    expect((await get(mk({ returnPath: "" }), f.dns, "spf")).result).toBe("fail");
  });
  it("an email that was saved before it was sent isn't failed for having no signature", async () => {
    expect((await get(mk({ unsent: true }), fake().dns, "dkim")).result).toBe("notChecked");
    expect((await get(mk(), fake().dns, "dkim")).result).toBe("fail");
  });
});

describe("spf", () => {
  const spf = (txt: Ans) => get(mk(), fake({ "news.example.com": txt }).dns, "spf");
  it("passes with -all or ~all", async () => {
    expect((await spf(["v=spf1 include:_spf.x.com -all"])).result).toBe("pass");
    expect((await spf(["v=spf1 ip4:1.2.3.4 ~all"])).result).toBe("pass");
  });
  it("warns with ?all, +all or no all", async () => {
    for (const r of ["v=spf1 ?all", "v=spf1 +all", "v=spf1 ip4:1.2.3.4"]) expect((await spf([r])).result).toBe("warning");
  });
  it("fails with none, or two records", async () => {
    expect((await spf([])).result).toBe("fail");
    expect((await spf(["v=spf1 -all", "v=spf1 ~all"])).result).toBe("fail");
    expect((await spf(["google-site-verification=abc"])).result).toBe("fail");
  });
  it("is notChecked when the lookup fails, and keeps the record as an example", async () => {
    const c = await spf(new Error("SERVFAIL"));
    expect(c.result).toBe("notChecked");
    expect(c.detail).toBe("The DNS lookup didn’t answer. Try the test again later.");
    expect((await spf(["v=spf1 -all"])).examples[0]).toBe("v=spf1 -all");
  });
  it("follows redirect= for the all rule", async () => {
    const c = await get(mk(), fake({ "news.example.com": ["v=spf1 redirect=_spf.x.com"], "_spf.x.com": ["v=spf1 -all"] }).dns, "spf");
    expect(c.result).toBe("pass");
  });
  it("counts include lookups and fails past 10, without fetching beyond the limit", async () => {
    const inc = Array.from({ length: 14 }, (_, i) => `include:i${i}.x.com`).join(" ");
    const f = fake({ "news.example.com": [`v=spf1 ${inc} -all`] });
    const c = await get(mk(), f.dns, "spf");
    expect(c.result).toBe("fail");
    expect(c.detail).toMatch(/limit is 10/);
    expect(f.calls.filter((x) => x.startsWith("txt i")).length).toBeLessThanOrEqual(10);
  });
  it("survives a loop", async () => {
    const f = fake({ "news.example.com": ["v=spf1 include:a.x.com -all"], "a.x.com": ["v=spf1 include:news.example.com -all"] });
    expect((await get(mk(), f.dns, "spf")).result).toBe("pass");
  });
  const PARTLY = "The SPF record couldn’t be fully checked: a DNS lookup for part of it didn’t answer. Try the test again later.";
  it("an include that fails means it couldn't be fully checked, never a pass", async () => {
    const f = fake({ "news.example.com": ["v=spf1 include:a.x.com include:bad.x.com -all"], "a.x.com": ["v=spf1 include:news.example.com -all"], "bad.x.com": new Error("timeout") });
    const c = await get(mk(), f.dns, "spf");
    expect(c.result).toBe("notChecked");
    expect(c.detail).toBe(PARTLY);
    expect(c.examples[0]).toBe("v=spf1 include:a.x.com include:bad.x.com -all");
  });
  it("a redirect that fails means it couldn't be fully checked", async () => {
    const c = await get(mk(), fake({ "news.example.com": ["v=spf1 redirect=_spf.x.com"], "_spf.x.com": new Error("SERVFAIL") }).dns, "spf");
    expect([c.result, c.detail]).toEqual(["notChecked", PARTLY]);
  });
  it("running out of time while following includes means it couldn't be fully checked", async () => {
    vi.useFakeTimers();
    const dns: Dns = {
      txt: async (n) => (n === "news.example.com" ? ["v=spf1 include:slow.x.com -all"] : new Promise(() => {})),
      mx: async () => [],
    };
    const p = run(mk(), dns);
    await vi.advanceTimersByTimeAsync(15_001);
    const c = (await p).find((x) => x.id === "spf")!;
    expect([c.result, c.detail]).toEqual(["notChecked", PARTLY]);
  });
  it("too many lookups still fails, even when an include didn't answer", async () => {
    const inc = Array.from({ length: 14 }, (_, i) => `include:i${i}.x.com`).join(" ");
    const c = await get(mk(), fake({ "news.example.com": [`v=spf1 ${inc} -all`], "i0.x.com": new Error("timeout") }).dns, "spf");
    expect(c.result).toBe("fail");
  });
});

describe("dkim", () => {
  const key = "v=DKIM1; k=rsa; p=MIGfMA0GCS";
  it("passes when the key is there and aligned", async () => {
    const e = mk({ dkim: [{ domain: "example.com", selector: "s1" }] });
    expect((await get(e, fake({ "s1._domainkey.example.com": [key] }).dns, "dkim")).result).toBe("pass");
  });
  it("warns when the key is found but signed by another domain", async () => {
    const e = mk({ dkim: [{ domain: "mailer.net", selector: "s1" }] });
    expect((await get(e, fake({ "s1._domainkey.mailer.net": [key] }).dns, "dkim")).result).toBe("warning");
  });
  it("passes when any one signature is aligned", async () => {
    const e = mk({ dkim: [{ domain: "mailer.net", selector: "a" }, { domain: "example.com", selector: "b" }] });
    const dns = fake({ "a._domainkey.mailer.net": [key], "b._domainkey.example.com": [key] }).dns;
    expect((await get(e, dns, "dkim")).result).toBe("pass");
  });
  it("fails for an .eml with no signature, a missing key or an empty key", async () => {
    expect((await get(mk(), fake().dns, "dkim")).result).toBe("fail");
    const e = mk({ dkim: [{ domain: "example.com", selector: "s1" }] });
    expect((await get(e, fake().dns, "dkim")).result).toBe("fail");
    expect((await get(e, fake({ "s1._domainkey.example.com": ["v=DKIM1; p="] }).dns, "dkim")).result).toBe("fail");
  });
  it("is notChecked when the lookup fails", async () => {
    const e = mk({ dkim: [{ domain: "example.com", selector: "s1" }] });
    expect((await get(e, fake({ "s1._domainkey.example.com": new Error("x") }).dns, "dkim")).result).toBe("notChecked");
  });
  it("without an .eml tries the common selectors: found warns, none is notChecked", async () => {
    const e = mk({ source: "html" });
    const c = await get(e, fake({ "selector1._domainkey.news.example.com": [key] }).dns, "dkim");
    expect(c.result).toBe("warning");
    expect(c.detail).toMatch(/selector1/);
    expect(c.detail).toMatch(/upload the \.eml/);
    expect((await get(e, fake().dns, "dkim")).result).toBe("notChecked");
  });
  it("only asks for the eight fallback selectors", async () => {
    const f = fake();
    await get(mk({ source: "text" }), f.dns, "dkim");
    const names = f.calls.filter((c) => c.includes("_domainkey")).map((c) => c.split(".")[0]!.replace("txt ", "")).sort();
    expect(names).toEqual(["dkim", "default", "google", "k1", "mail", "s1", "selector1", "selector2"].sort());
  });
  it("shows Authentication-Results lines for an .eml", async () => {
    const c = await get(mk({ authResults: ["mx.google.com; dkim=pass"] }), fake().dns, "dkim");
    expect(c.examples).toContain("mx.google.com; dkim=pass");
  });
});

describe("dmarc", () => {
  const d = (txt: Record<string, Ans>) => get(mk(), fake(txt).dns, "dmarc");
  it("passes with quarantine or reject, warns with none, fails with no record", async () => {
    expect((await d({ "_dmarc.news.example.com": ["v=DMARC1; p=reject"] })).result).toBe("pass");
    expect((await d({ "_dmarc.news.example.com": ["v=DMARC1; p=quarantine; pct=100"] })).result).toBe("pass");
    expect((await d({ "_dmarc.news.example.com": ["v=DMARC1; p=none"] })).result).toBe("warning");
    expect((await d({})).result).toBe("fail");
  });
  it("falls back to the organisation's domain", async () => {
    const e = mk({ fromAddress: "a@news.shop.co.uk" });
    const f = fake({ "_dmarc.shop.co.uk": ["v=DMARC1; p=reject"] });
    expect((await get(e, f.dns, "dmarc")).result).toBe("pass");
    expect(f.calls).toContain("txt _dmarc.news.shop.co.uk");
  });
  it("is notChecked when the lookup fails", async () => {
    expect((await d({ "_dmarc.news.example.com": new Error("x") })).result).toBe("notChecked");
  });
});

describe("mx", () => {
  const m = (mx: Record<string, Mx>) => get(mk(), fake({}, mx).dns, "mx");
  it("passes with mail servers, fails with none or a null MX", async () => {
    expect((await m({ "news.example.com": [{ exchange: "mx.example.com", priority: 10 }] })).result).toBe("pass");
    expect((await m({})).result).toBe("fail");
    expect((await m({ "news.example.com": [{ exchange: ".", priority: 0 }] })).result).toBe("fail");
    expect((await m({ "news.example.com": new Error("x") })).result).toBe("notChecked");
  });
});

describe("names and budget", () => {
  it("looks up lower-case punycode names", async () => {
    const f = fake();
    await run(mk({ fromAddress: "A@Mail.Example.COM" }), f.dns);
    await run(mk({ fromAddress: "a@bücher.example" }), f.dns);
    expect(f.calls).toContain("txt mail.example.com");
    expect(f.calls).toContain("txt _dmarc.mail.example.com");
    expect(f.calls).toContain("mx xn--bcher-kva.example");
  });
  it("asks each name once", async () => {
    const f = fake();
    await run(mk(), f.dns);
    expect(new Set(f.calls).size).toBe(f.calls.length);
  });
  it("gives notChecked for everything when no lookup ever answers, within 15 s", async () => {
    vi.useFakeTimers();
    const dns: Dns = { txt: () => new Promise(() => {}), mx: () => new Promise(() => {}) };
    const p = run(mk({ dkim: [{ domain: "example.com", selector: "s1" }] }), dns);
    await vi.advanceTimersByTimeAsync(15_001);
    const cs = await p;
    expect(cs.map((c) => c.result)).toEqual(["notChecked", "notChecked", "notChecked", "notChecked"]);
  });
  it("is notChecked, not a crash, without a sender address", async () => {
    const cs = await run(mk({ fromAddress: "" }), fake().dns);
    expect(cs.every((c) => c.result === "notChecked")).toBe(true);
  });
});

describe("a press release", () => {
  const dkim = async (e: Email, type: "newsletter" | "coldEmail" | "pressRelease") => { const c = (await authChecks(e, { dns: fake().dns, type })).find((x) => x.id === "dkim")!; return [c.result, c.detail]; };
  it("isn't signed before it is sent, which only a press release is forgiven", async () => {
    expect(await dkim(mk(), "pressRelease")).toEqual(["notChecked", "It was saved before it was sent, so it isn't signed yet."]);
    for (const t of ["newsletter", "coldEmail"] as const) expect((await dkim(mk(), t))[0]).toBe("fail");
  });
  it("still fails for a key that isn't published, and without SPF or DMARC as before", async () => {
    const signed = mk({ dkim: [{ domain: "news.example.com", selector: "a" }] as Email["dkim"] }), of = async (type: "coldEmail" | "pressRelease") => (await authChecks(signed, { dns: fake().dns, type })).map((c) => [c.id, c.result]);
    expect(await dkim(signed, "pressRelease")).toEqual(["fail", expect.stringContaining("isn't published")]);
    expect(await of("pressRelease")).toEqual(await of("coldEmail"));
    expect(await of("pressRelease")).toContainEqual(["spf", "fail"]);
  });
});

it("a sequence and a product email are looked up as a newsletter is", async () => {
  const mail = mk({ dkim: [{ domain: "news.example.com", selector: "a" }] as Email["dkim"] }), of = (type: "newsletter" | "sequence" | "productEmail") => authChecks(mail, { dns: fake().dns, type });
  const usual = await of("newsletter");
  expect(usual).toHaveLength(4);
  expect([await of("sequence"), await of("productEmail")]).toEqual([usual, usual]);
});

describe("DMARC sp=", () => {
  const org = (rec: string) => get(mk(), fake({ "_dmarc.example.com": [rec] }).dns, "dmarc");
  it("judges a subdomain by sp= when the organisation's record has one, else by p=", async () => {
    expect((await org("v=DMARC1; p=reject; sp=none")).result).toBe("warning");
    expect((await org("v=DMARC1; p=reject; sp=none")).detail).toMatch(/sp=none/);
    expect((await org("v=DMARC1; p=none; sp=reject")).result).toBe("pass");
    expect((await org("v=DMARC1; p=reject")).result).toBe("pass");
  });
  it("ignores sp= for the domain's own record", async () => {
    const own = await get(mk({ fromAddress: "a@example.com" }), fake({ "_dmarc.example.com": ["v=DMARC1; p=reject; sp=none"] }).dns, "dmarc");
    expect(own.result).toBe("pass");
    expect((await get(mk(), fake({ "_dmarc.news.example.com": ["v=DMARC1; p=reject; sp=none"] }).dns, "dmarc")).result).toBe("pass");
  });
});

describe("SPF empty lookups", () => {
  it("counts a, mx and exists names that have no record, when addresses can be looked up", async () => {
    const rec = "v=spf1 a:gone1.example mx:gone2.example/24 exists:gone3.example a -all", hosts = { "news.example.com": ["192.0.2.1"] };
    expect(await get(mk(), fake({ "news.example.com": [rec] }, {}, hosts).dns, "spf")).toMatchObject({ result: "fail", detail: expect.stringContaining("3 names that have no DNS record") });
    expect((await get(mk(), fake({ "news.example.com": [rec] }, {}, { ...hosts, "gone1.example": ["192.0.2.2"] }).dns, "spf")).result).toBe("pass");
    // Without addresses, or when one doesn't answer, nothing is held against the record. A name with a macro isn't asked for.
    expect((await get(mk(), fake({ "news.example.com": [rec] }).dns, "spf")).result).toBe("pass");
    expect((await get(mk(), fake({ "news.example.com": [rec] }, {}, { ...hosts, "gone1.example": new Error("SERVFAIL") }).dns, "spf")).result).toBe("pass");
    const macro = fake({ "news.example.com": ["v=spf1 exists:%{i}.a.example exists:%{i}.b.example exists:%{i}.c.example -all"] }, {}, hosts); expect((await get(mk(), macro.dns, "spf")).result).toBe("pass"); expect(macro.calls.filter((c) => c.startsWith("a "))).toEqual([]);
  });
  const spf = (rec: string, more: Record<string, Ans> = {}) => get(mk(), fake({ "news.example.com": [rec], ...more }).dns, "spf");
  it("allows two names with no record, fails at three", async () => {
    expect((await spf("v=spf1 include:a.x.com include:b.x.com -all")).result).toBe("pass");
    const c = await spf("v=spf1 include:a.x.com include:b.x.com include:c.x.com -all");
    expect(c.result).toBe("fail");
    expect(c.detail).toMatch(/limit is 2/);
  });
  it("counts an empty redirect, not a name with other TXT records or one with macros", async () => {
    expect((await spf("v=spf1 include:a.x.com include:b.x.com redirect=c.x.com")).result).toBe("fail");
    const other = { "c.x.com": ["hello"] };
    expect((await spf("v=spf1 include:a.x.com include:b.x.com include:c.x.com include:%{d}.x.com -all", other)).result).toBe("pass");
  });
});

describe("DKIM with a rejected lookup", () => {
  const key = "v=DKIM1; k=rsa; p=MIGfMA0GCS", bad = new Error("x");
  const dkim = (domains: string[], txt: Record<string, Ans>) => get(mk({ dkim: domains.map((domain, i) => ({ domain, selector: "s" + i })) }), fake(txt).dns, "dkim");
  it("still counts the other signatures' answers", async () => {
    expect((await dkim(["mailer.net", "example.com"], { "s0._domainkey.mailer.net": bad, "s1._domainkey.example.com": [key] })).result).toBe("pass");
    expect((await dkim(["mailer.net", "other.net"], { "s0._domainkey.mailer.net": bad, "s1._domainkey.other.net": [key] })).result).toBe("warning");
  });
  it("is notChecked when the unanswered one could change the result", async () => {
    expect((await dkim(["example.com", "mailer.net"], { "s0._domainkey.example.com": bad, "s1._domainkey.mailer.net": [key] })).result).toBe("notChecked");
    expect((await dkim(["mailer.net", "other.net"], { "s0._domainkey.mailer.net": bad })).result).toBe("notChecked");
  });
});

it("knows the second-level names under .jp", () => {
  for (const s of ["co", "or", "ne", "ac", "ad", "ed", "go", "gr", "lg"]) expect(orgDomain(`news.shop.${s}.jp`)).toBe(`shop.${s}.jp`);
  expect(orgDomain("news.shop.or.de")).toBe("or.de");
  expect(orgDomain("news.shop.jp")).toBe("shop.jp");
});
