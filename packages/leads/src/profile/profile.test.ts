// Company profiles (feat/ai-profiles): extraction on recorded real sites
// (packages/leads/quality/profiles/, recorded 2026-12-01), the rule that no
// value is kept without its source, Qwen's constrained JSON and refusals, the
// gate, link picking and robots.txt, and cancelling.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  buildCompanyProfile,
  Cancelled,
  findQuote,
  isSourced,
  mergeProfileFields,
  OPEN_GATE,
  parseQwenProfile,
  pickProfileLinks,
  PROFILE_GATE,
  profileFresh,
  profileMatchText,
  profilePage,
  PROFILE_VERSION,
  readProfilePages,
  ruleProfile,
  type ProfilePage,
  type ProfilePageKind,
  type TextModels,
} from ".";

const QUALITY = join(__dirname, "../../quality/profiles");

/** A recorded site from the quality gate's set, as the profile reads it. */
function recordedSite(slug: string): ProfilePage[] {
  const index = JSON.parse(readFileSync(join(QUALITY, slug, "pages.json"), "utf8")) as { finalUrl: string; kind: string; file: string }[];
  return index.map((p) => {
    const kind = (["home", "about", "products", "services", "solutions", "industries", "customers", "locations", "contact", "certifications"].includes(p.kind) ? p.kind : "other") as ProfilePageKind;
    const { links: _l, ...page } = profilePage(p.finalUrl, gunzipSync(readFileSync(join(QUALITY, slug, p.file))).toString("utf8"), kind);
    return page;
  });
}

const pageText = (pages: ProfilePage[]) => pages.flatMap((p) => [p.title ?? "", p.description ?? "", ...p.lines, ...(p.footer ?? [])]);

describe("rules on recorded real sites", () => {
  it("fintual.cl (Spanish): the certification it states, its language and its own description, each quoting the page", () => {
    const pages = recordedSite("fintual-cl");
    const { fields } = ruleProfile(pages);
    expect(fields.certifications?.items.map((i) => i.value)).toEqual(["ISO 27001"]);
    expect(fields.certifications?.items[0]!.quote).toContain("27001");
    expect(fields.languages?.items[0]).toMatchObject({ value: "es", quote: '<html lang="es-CL">' });
    expect(fields.summary?.items[0]!.value).toMatch(/^Fintual es la app/);
    expect(fields.business_model?.items[0]!.value).toBe("financial_services");
  });

  it("bobharveyroofing.com (US roofer): a contractor selling to homeowners, with its address", () => {
    const { fields } = ruleProfile(recordedSite("bobharveyroofing-com"));
    expect(fields.business_model?.items[0]!.value).toBe("contractor_trades");
    expect(fields.audience?.items[0]!.value).toBe("b2c");
    expect(fields.locations?.items[0]!.value).toMatch(/Layton, UT/);
  });

  it("kuehne-nagel.com: a logistics provider in many languages", () => {
    const { fields } = ruleProfile(recordedSite("kuehne-nagel-com"));
    expect(fields.business_model?.items[0]!.value).toBe("logistics_provider");
    expect(fields.languages!.items.map((i) => i.value)).toEqual(expect.arrayContaining(["en", "de", "fr", "es", "ja"]));
  });

  it("every value from the rules has its page and a quote that is on that page", () => {
    for (const slug of ["fintual-cl", "bobharveyroofing-com", "kuehne-nagel-com"]) {
      const pages = recordedSite(slug);
      const { fields } = ruleProfile(pages);
      for (const [key, f] of Object.entries(fields)) {
        for (const item of f!.items) {
          expect(isSourced(item), `${slug} ${key}`).toBe(true);
          expect(pages.some((p) => p.url === item.url), `${slug} ${key} url`).toBe(true);
          if (key !== "languages") expect(findQuote(pageText(pages), item.quote) ?? pageText(pages).find((l) => l.includes(item.quote)), `${slug} ${key}: ${item.quote}`).toBeTruthy();
        }
      }
    }
  });
});

describe("no value without a source", () => {
  it("drops items without a URL or quote, and a field left with none", () => {
    const f = { items: [{ value: "payroll", url: "https://a.test/", quote: "" }], confidence: 0.6, method: "qwen" as const, model: "qwen3-1.7b", stated: false };
    const { fields, held } = mergeProfileFields({ qwen: { sells: f } }, OPEN_GATE);
    expect(fields.sells).toBeUndefined();
    expect(held).toEqual([]);
    const ok = { ...f, items: [{ value: "payroll", url: "https://a.test/", quote: "We run payroll for 300 firms" }, { value: "tax", url: "not a url", quote: "x y z" }] };
    expect(mergeProfileFields({ qwen: { sells: ok } }, OPEN_GATE).fields.sells?.items.map((i) => i.value)).toEqual(["payroll"]);
  });

  it("holds back a field whose step didn't pass the gate, and says so", () => {
    const f = { items: [{ value: "manufacturing", url: "https://a.test/", quote: "Serving manufacturers since 1990" }], confidence: 0.6, method: "rules" as const, model: null, stated: true };
    const gate = { ...PROFILE_GATE, industries_served: { rules: false } };
    const r = mergeProfileFields({ rules: { industries_served: f } }, gate);
    expect(r.fields.industries_served).toBeUndefined();
    expect(r.held).toEqual(["industries_served"]);
  });
});

const page = (lines: string[], extra: Partial<ProfilePage> = {}): ProfilePage => ({ url: "https://acme.test/", kind: "home", lines, headings: [], title: "Acme Payroll", description: null, lang: "en", hreflang: [], address: null, ...extra });

describe("Qwen's constrained JSON", () => {
  const pages = [page(["Acme runs payroll and HR software for dental practices across the UK.", "We help small businesses pay their staff on time, every time."])];

  it("keeps values whose quote is on the page, with that page as the source", () => {
    const out = parseQwenProfile(
      {
        summary: { text: "Acme runs payroll software for dental practices in the UK.", quote: "Acme runs payroll and HR software for dental practices" },
        sells: [{ item: "Payroll software", quote: "Acme runs payroll and HR software for dental practices" }],
        customer_types: [{ item: "dental practices", quote: "payroll and HR software for dental practices across the UK" }],
        industries_served: [{ industry: "healthcare", quote: "software for dental practices across the UK" }],
        business_model: { value: "saas", quote: "Acme runs payroll and HR software" },
      },
      pages,
      "qwen3-1.7b",
    );
    expect(out.sells?.items).toEqual([{ value: "payroll software", url: "https://acme.test/", quote: "Acme runs payroll and HR software for dental practices across the UK." }]);
    expect(out.summary?.items[0]!.value).toBe("Acme runs payroll software for dental practices in the UK.");
    expect(out.industries_served?.items[0]!.value).toBe("healthcare");
    expect(out.business_model?.items[0]!.value).toBe("saas");
    expect(Object.values(out).every((f) => f!.method === "qwen" && f!.model === "qwen3-1.7b" && !f!.stated)).toBe(true);
  });

  it("drops invented quotes, refusals, values off the lists and summaries that add facts", () => {
    const out = parseQwenProfile(
      {
        summary: { text: "Acme, founded in 1985, serves 4,000 clients worldwide.", quote: "Acme runs payroll and HR software" },
        sells: [{ item: "Accounting", quote: "We do accounting for everyone in Europe" }, { item: "I cannot determine this", quote: "Acme runs payroll and HR software" }],
        customer_types: [],
        industries_served: [{ industry: "space_mining", quote: "Acme runs payroll and HR software" }],
        business_model: { value: "unknown", quote: "" },
      },
      pages,
      "qwen3-1.7b",
    );
    expect(out).toEqual({});
  });

  it("drops summaries that don't read like one: another language, a copied title, a phone number, a drifting script", () => {
    const sum = (text: string) => parseQwenProfile({ summary: { text, quote: "Acme runs payroll and HR software for dental practices" } }, pages, "q").summary?.items[0]!.value ?? null;
    expect(sum("Acme ayuda a clínicas dentales a gestionar sus nóminas de forma flexible y eficiente.")).toBeNull();
    expect(sum("Acme Payroll | Payroll and HR software for dental practices in the UK")).toBeNull();
    expect(sum("Acme runs payroll for dental practices in the UK, call 0113 496 0000 today.")).toBeNull();
    expect(sum("Acme runs payroll and HR software for dental practices 信心 in the UK.")).toBeNull();
    expect(sum("Acme runs payroll and HR software for dental practices across the UK.")).toBe("Acme runs payroll and HR software for dental practices across the UK.");
  });

  it("answers nothing for a missing or broken answer", () => {
    expect(parseQwenProfile(null, pages, "q")).toEqual({});
    expect(parseQwenProfile("I'm sorry", pages, "q")).toEqual({});
    expect(parseQwenProfile([1, 2], pages, "q")).toEqual({});
    expect(parseQwenProfile({ sells: "payroll" }, pages, "q")).toEqual({});
  });
});

const fakeModels = (answer: unknown, opts: { delay?: number } = {}): TextModels & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    tier: "16gb",
    versions: { embed: "e5-small", entities: "gliner-multi", llm: "qwen3-1.7b" },
    has: { embed: false, entities: false, llm: true },
    embed: async () => [],
    extractEntities: async () => [],
    async generateJson<T>(): Promise<T | null> {
      calls.push("generate_json");
      if (opts.delay) await new Promise((r) => setTimeout(r, opts.delay));
      return answer as T;
    },
  };
};

describe("building a profile", () => {
  const pages = [page(["Acme runs payroll and HR software for dental practices across the UK.", "We help small businesses pay their staff on time, every time."], { description: "Acme runs payroll and HR software for dental practices across the United Kingdom since 2009." })];
  const answer = { summary: { text: "Acme sells payroll software to UK dental practices.", quote: "Acme runs payroll and HR software for dental practices" }, sells: [{ item: "payroll software", quote: "Acme runs payroll and HR software for dental practices" }, { item: "HR software", quote: "Acme runs payroll and HR software" }], customer_types: [], industries_served: [], business_model: { value: "saas", quote: "Acme runs payroll and HR software" } };

  it("by default Qwen only writes the summary (the lists didn't pass the gate), in one short call", async () => {
    const m = fakeModels({ summary: answer.summary });
    const p = await buildCompanyProfile({ url: "https://acme.test/", pages }, { models: m });
    expect(p.fields.summary).toMatchObject({ method: "qwen", model: "qwen3-1.7b" });
    expect(p.fields.sells).toBeUndefined();
    expect(m.calls).toEqual(["generate_json"]);
  });

  it("rules first, Qwen for the summary and lists, the gate deciding; versioned and dated", async () => {
    const p = await buildCompanyProfile({ url: "https://acme.test/", pages }, { models: fakeModels(answer), gate: OPEN_GATE, now: new Date("2026-12-01T10:00:00Z") });
    expect(p.version).toBe(PROFILE_VERSION);
    expect(p.tier).toBe("16gb");
    expect(p.fields.summary).toMatchObject({ method: "qwen", stated: false });
    expect(p.fields.languages?.items[0]!.value).toBe("en");
    expect(p.fields.sells?.items.map((i) => i.value)).toEqual(["payroll software", "hr software"]);
    expect(profileFresh(p, new Date("2026-12-20T00:00:00Z"))).toBe(true);
    expect(profileFresh(p, new Date("2027-01-15T00:00:00Z"))).toBe(false);
    expect(profileFresh({ ...p, version: "profile:v0" }, new Date("2026-12-02T00:00:00Z"))).toBe(false);
    expect(profileMatchText(p)).toContain("payroll software");
  });

  it("runs the rules alone without models", async () => {
    const p = await buildCompanyProfile({ url: "https://acme.test/", pages });
    expect(p.tier).toBe("rules");
    expect(p.fields.summary).toMatchObject({ method: "rules", stated: true });
  });

  it("stops when cancelled, between steps", async () => {
    const ac = new AbortController();
    const m = fakeModels(answer, { delay: 20 });
    const run = buildCompanyProfile({ url: "https://acme.test/", pages }, { models: m, signal: ac.signal });
    setTimeout(() => ac.abort(), 5);
    await expect(run).rejects.toBeInstanceOf(Cancelled);
    ac.abort();
    await expect(buildCompanyProfile({ url: "https://acme.test/", pages }, { models: m, signal: ac.signal })).rejects.toBeInstanceOf(Cancelled);
  });
});

describe("reading the pages", () => {
  it("picks one page per kind by link text or path, same site only, in the profile's order", () => {
    const home = new URL("https://www.acme.test/");
    const picks = pickProfileLinks(
      [
        { href: "https://www.acme.test/blog/our-services-news", text: "News" },
        { href: "https://acme.test/leistungen", text: "Leistungen" },
        { href: "https://www.acme.test/kontakt", text: "Kontakt" },
        { href: "https://other.test/products", text: "Products" },
        { href: "https://www.acme.test/x/industries/", text: "" },
        { href: "https://www.acme.test/shop", text: "Produkte" },
        { href: "https://www.acme.test/about-us", text: "About us" },
      ],
      home,
    );
    expect(picks).toEqual([
      { url: "https://www.acme.test/shop", kind: "products" },
      { url: "https://www.acme.test/leistungen", kind: "services" },
      { url: "https://www.acme.test/x/industries/", kind: "industries" },
      { url: "https://www.acme.test/kontakt", kind: "contact" },
    ]);
  });

  it("obeys robots.txt and reads only allowed pages", async () => {
    const seen: string[] = [];
    const fetchFake = (async (url: string | URL) => {
      const u = String(url);
      seen.push(u);
      const html = (body: string) => new Response(`<html lang="en"><head><title>Acme</title></head><body>${body}</body></html>`, { headers: { "content-type": "text/html" } });
      if (u.endsWith("/robots.txt")) return new Response("User-agent: *\nDisallow: /services\n", { headers: { "content-type": "text/plain" } });
      if (u === "https://acme.test/") return html('<a href="/services">Services</a><a href="/products">Products</a><p>Acme makes widgets for factories.</p>');
      if (u === "https://acme.test/products") return html("<h2>Industrial widgets</h2><p>Our widgets run in 40 plants.</p>");
      return new Response("no", { status: 404 });
    }) as unknown as typeof fetch;
    const r = await readProfilePages("acme.test", { fetch: fetchFake, minGapMs: 0 });
    expect(r.pages.map((p) => p.kind)).toEqual(["home", "products"]);
    expect(seen).not.toContain("https://acme.test/services");
  });
});

describe("the fit score reads the profile", () => {
  it("a business model or an industry served can match a target category, citing the profile", async () => {
    const { scoreLead } = await import("../score");
    const base = { category: null, city: null, country: null, address: null, website: "https://a.test/", email: null, phone: null, tech: [], peopleCount: 0, bestEmailStatus: null };
    const targets = { categories: ["contractors", "healthcare"], locations: [], tech: [] };
    const cat = (profile: { businessModel: string | null; industriesServed: string[] } | null) => scoreLead({ ...base, profile }, targets).reasons.find((r) => r.factor === "category")!;
    expect(cat({ businessModel: "contractor_trades", industriesServed: [] })).toMatchObject({ points: 25, text: 'Their website shows a business of type "contractor", matching "contractors" (company profile).' });
    expect(cat({ businessModel: "saas", industriesServed: ["healthcare"] })).toMatchObject({ points: 15, text: 'They serve healthcare, matching "healthcare" (company profile).' });
    expect(cat(null)).toMatchObject({ points: 0, text: "Category unknown.", missing: true });
  });
});
