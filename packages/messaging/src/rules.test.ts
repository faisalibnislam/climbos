import { describe, expect, it } from "vitest";
import {
  eligibility,
  idempotencyKey,
  JOURNEY_TEMPLATES,
  render,
  sendGuard,
  unsubscribeToken,
  verifyUnsubscribeToken,
  type Contact,
  type Step,
} from "./index";

const base: Contact = {
  id: "c1",
  email: "sam@example.com",
  phone: "+447700900123",
  firstName: "Sam",
  consent: "opted_in",
  kind: "consumer",
  country: "GB",
  unsubscribed: false,
};
const c = (over: Partial<Contact>): Contact => ({ ...base, ...over });
const ok = { suppressed: false };

describe("eligibility", () => {
  it("counts an opt-in only for the channels it was recorded on", () => {
    const c: Contact = { ...base, consent: "opted_in", phone: "+447700900123", marketingChannels: ["email"] };
    expect(eligibility(c, "email", { suppressed: false }).ok).toBe(true);
    expect(eligibility(c, "sms", { suppressed: false })).toEqual({ ok: false, reason: expect.stringMatching(/opt in to text messages/) });
    expect(eligibility({ ...c, marketingChannels: ["email", "whatsapp"] }, "whatsapp", { suppressed: false }).ok).toBe(true);
    // An enquiry form leaves no marketing channel: not eligible even if consent says opted_in.
    expect(eligibility({ ...c, marketingChannels: [] }, "email", { suppressed: false }).ok).toBe(false);
    // SMS opt-in without email consent still allows SMS.
    expect(eligibility({ ...c, consent: "none", marketingChannels: ["sms"] }, "sms", { suppressed: false }).ok).toBe(true);
  });

  type Row = [string, Partial<Contact>, "email" | "sms" | "whatsapp", { suppressed: boolean; sharedDomain?: boolean }, boolean];
  const rows: Row[] = [
    ["opted-in consumer, email", {}, "email", ok, true],
    ["opted-in consumer, sms", {}, "sms", ok, true],
    ["opted-in consumer, whatsapp", {}, "whatsapp", ok, true],
    ["customer consumer, email", { consent: "customer" }, "email", ok, true],
    ["customer consumer, sms", { consent: "customer" }, "sms", ok, false],
    ["customer consumer, whatsapp", { consent: "customer" }, "whatsapp", ok, false],
    ["customer business, email", { consent: "customer", kind: "business" }, "email", ok, true],
    ["LI consumer, email, own domain", { consent: "legitimate_interest" }, "email", { suppressed: false, sharedDomain: false }, false],
    ["LI business, email, shared domain (default)", { consent: "legitimate_interest", kind: "business" }, "email", ok, false],
    ["LI business, email, shared domain", { consent: "legitimate_interest", kind: "business" }, "email", { suppressed: false, sharedDomain: true }, false],
    ["LI business, email, own domain", { consent: "legitimate_interest", kind: "business" }, "email", { suppressed: false, sharedDomain: false }, true],
    ["LI business in CA, own domain", { consent: "legitimate_interest", kind: "business", country: "CA" }, "email", { suppressed: false, sharedDomain: false }, false],
    ["LI business in au, own domain", { consent: "legitimate_interest", kind: "business", country: "au" }, "email", { suppressed: false, sharedDomain: false }, false],
    ["LI business, sms", { consent: "legitimate_interest", kind: "business" }, "sms", ok, false],
    ["no consent, email", { consent: "none" }, "email", ok, false],
    ["no consent, sms", { consent: "none" }, "sms", ok, false],
    ["unsubscribed, email", { unsubscribed: true }, "email", ok, false],
    ["unsubscribed, sms", { unsubscribed: true }, "sms", ok, false],
    ["suppressed, email", {}, "email", { suppressed: true }, false],
    ["suppressed, whatsapp", {}, "whatsapp", { suppressed: true }, false],
    ["no email", { email: null }, "email", ok, false],
    ["bad email", { email: "not-an-email" }, "email", ok, false],
    ["no phone", { phone: null }, "sms", ok, false],
    ["phone without country code", { phone: "07700900123" }, "sms", ok, false],
    ["phone with spaces", { phone: "+44 7700 900123" }, "whatsapp", ok, true],
  ];
  it.each(rows)("%s", (_, over, channel, opts, expected) => {
    const r = eligibility(c(over), channel, opts);
    expect(r.ok).toBe(expected);
    if (!r.ok) expect(r.reason).toMatch(/^[A-Z].+\.$/);
  });

  it("puts unsubscribed ahead of every other reason", () => {
    const r = eligibility(c({ unsubscribed: true, consent: "none", email: null }), "email", { suppressed: true });
    expect(r).toEqual({ ok: false, reason: "This contact has unsubscribed." });
  });

  it("explains the shared-domain rule in plain English", () => {
    const r = eligibility(c({ consent: "legitimate_interest", kind: "business" }), "email", ok);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("shared sending domain");
  });
});

describe("render", () => {
  const vars = {
    firstName: "Sam",
    business: "Hill & Co",
    address: "1 High Street, Bristol",
    unsubscribeUrl: "https://climbos.app/u/abc",
    link: "https://shop.example.com/cart?id=1&x=2",
  };
  const email: Step = {
    id: "s1",
    waitHours: 0,
    channel: "email",
    subject: "Hi {{firstName}}\r\nBcc: evil@example.com",
    body: "Hi {{firstName}}, <b>thanks</b> from {{business}}.\n\nCart: {{link}}",
  };

  it("fills placeholders and adds the footer to text", () => {
    const r = render(email, vars);
    expect(r.text).toContain("Hi Sam, <b>thanks</b> from Hill & Co.");
    expect(r.text).toContain("Hill & Co\n1 High Street, Bristol\nUnsubscribe: https://climbos.app/u/abc");
  });

  it("strips line breaks from the subject (no header injection)", () => {
    expect(render(email, vars).subject).toBe("Hi Sam Bcc: evil@example.com");
  });

  it("escapes HTML and links URLs safely", () => {
    const html = render(email, vars).html ?? "";
    expect(html).toContain("&lt;b&gt;thanks&lt;/b&gt; from Hill &amp; Co.");
    expect(html).not.toContain("<b>");
    expect(html).toContain('<a href="https://shop.example.com/cart?id=1&amp;x=2">');
    expect(html).toContain('<a href="https://climbos.app/u/abc" style="color:#666">Unsubscribe</a>');
    expect(html).toContain("1 High Street, Bristol");
  });

  it("escapes markup that arrives in variables", () => {
    const html = render(email, { ...vars, firstName: '<img src=x onerror="alert(1)">' }).html ?? "";
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("falls back to 'there' for a missing first name", () => {
    const { firstName: _, ...rest } = vars;
    expect(render(email, rest).text.startsWith("Hi there,")).toBe(true);
  });

  it("refuses to render email without address, unsubscribe link or a placeholder value", () => {
    const { address: _a, ...noAddress } = vars;
    const { unsubscribeUrl: _u, ...noUnsub } = vars;
    const { link: _l, ...noLink } = vars;
    expect(() => render(email, noAddress)).toThrow("{{address}}");
    expect(() => render(email, noUnsub)).toThrow("{{unsubscribeUrl}}");
    expect(() => render(email, noLink)).toThrow("{{link}}");
    expect(() => render(email, { ...vars, unsubscribeUrl: "javascript:alert(1)" })).toThrow("http");
  });

  it("adds the sender and STOP line to SMS, with no HTML", () => {
    const r = render({ id: "t", waitHours: 0, channel: "sms", body: "Hi {{firstName}}, your order is ready." }, vars);
    expect(r).toEqual({ text: "Hill & Co: Hi Sam, your order is ready.\nReply STOP to opt out" });
  });

  it("renders every template with the standard variables", () => {
    for (const make of Object.values(JOURNEY_TEMPLATES)) {
      const j = make({ name: "Hill & Co", reviewUrl: "https://g.page/r/abc/review", storeUrl: "https://shop.example.com" });
      for (const step of j.steps) {
        const r = render(step, vars);
        expect(r.text).not.toMatch(/\{\{/);
        expect(r.subject).toBeTruthy();
      }
    }
  });

  it("review request links every customer to the review page and offers a private reply", () => {
    const j = JOURNEY_TEMPLATES.review_request({ name: "Hill & Co", reviewUrl: "https://g.page/r/abc/review" });
    for (const step of j.steps) {
      expect(step.body).toContain("https://g.page/r/abc/review");
      expect(step.body).toMatch(/reply/i);
      expect(step.condition).not.toBe("not_purchased");
    }
  });
});

describe("sendGuard", () => {
  it("allows normal sending", () => {
    expect(sendGuard({ sent: 20, bounced: 0, complaints: 0, windowHours: 24 })).toEqual({ ok: true });
    expect(sendGuard({ sent: 0, bounced: 0, complaints: 0, windowHours: 24 })).toEqual({ ok: true });
  });

  it("pauses at the shared-domain cap of 50 a day", () => {
    expect(sendGuard({ sent: 49, bounced: 0, complaints: 0, windowHours: 24 }).ok).toBe(true);
    const r = sendGuard({ sent: 50, bounced: 0, complaints: 0, windowHours: 24 });
    expect(r).toMatchObject({ ok: false, pause: true });
  });

  it("scales the cap to the window", () => {
    expect(sendGuard({ sent: 24, bounced: 0, complaints: 0, windowHours: 12 }).ok).toBe(true);
    expect(sendGuard({ sent: 25, bounced: 0, complaints: 0, windowHours: 12 }).ok).toBe(false);
  });

  it("pauses above 4% bounces, not at 4%", () => {
    const limits = { maxPerDay: 10_000 };
    expect(sendGuard({ sent: 1000, bounced: 40, complaints: 0, windowHours: 24 }, limits).ok).toBe(true);
    const r = sendGuard({ sent: 1000, bounced: 41, complaints: 0, windowHours: 24 }, limits);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("bounced");
  });

  it("pauses above 0.1% complaints, not at 0.1%", () => {
    const limits = { maxPerDay: 100_000 };
    expect(sendGuard({ sent: 10_000, bounced: 0, complaints: 10, windowHours: 24 }, limits).ok).toBe(true);
    const r = sendGuard({ sent: 10_000, bounced: 0, complaints: 11, windowHours: 24 }, limits);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("spam");
  });

  it("honours custom limits and rejects bad stats", () => {
    expect(sendGuard({ sent: 900, bounced: 0, complaints: 0, windowHours: 24 }, { maxPerDay: 1000 }).ok).toBe(true);
    expect(() => sendGuard({ sent: -1, bounced: 0, complaints: 0, windowHours: 24 })).toThrow();
    expect(() => sendGuard({ sent: 1, bounced: 0, complaints: 0, windowHours: 0 })).toThrow();
  });
});

describe("idempotencyKey", () => {
  const parts = { workspaceId: "w1", journeyId: "j1", contactId: "c1", stepId: "s1" };
  it("is stable sha256 hex", () => {
    const k = idempotencyKey(parts);
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(idempotencyKey({ ...parts })).toBe(k);
    // Pinned: changing the key format would let retries after a deploy send twice.
    expect(k).toBe("d7586f93f3f4995c04ddafc41422a671a7aa7e6229222d0f666d562c6d11bb2f");
  });
  it("changes with any part and can't be confused by delimiters", () => {
    const k = idempotencyKey(parts);
    expect(idempotencyKey({ ...parts, stepId: "s2" })).not.toBe(k);
    expect(idempotencyKey({ ...parts, workspaceId: "w1:j1", journeyId: "" })).not.toBe(
      idempotencyKey({ ...parts, workspaceId: "w1", journeyId: ":j1" }),
    );
  });
});

describe("unsubscribe tokens", () => {
  const secret = "s".repeat(40);
  it("round-trips and is URL-safe", () => {
    const t = unsubscribeToken(secret, "ws_1", "contact/ü+1");
    expect(t).toMatch(/^[A-Za-z0-9_.-]+$/);
    expect(verifyUnsubscribeToken(secret, t)).toEqual({ workspaceId: "ws_1", contactId: "contact/ü+1" });
  });
  it("rejects tampering, wrong secrets and junk", () => {
    const t = unsubscribeToken(secret, "ws_1", "c1");
    const [v, , c1, sig] = t.split(".");
    const swapped = [v, Buffer.from("ws_2").toString("base64url"), c1, sig].join(".");
    expect(verifyUnsubscribeToken(secret, swapped)).toBeNull();
    expect(verifyUnsubscribeToken(secret, t.slice(0, -1) + (t.endsWith("A") ? "B" : "A"))).toBeNull();
    expect(verifyUnsubscribeToken("x".repeat(40), t)).toBeNull();
    expect(verifyUnsubscribeToken(secret, "")).toBeNull();
    expect(verifyUnsubscribeToken(secret, "v1.a.b")).toBeNull();
    expect(verifyUnsubscribeToken(secret, `v2${t.slice(2)}`)).toBeNull();
  });
  it("refuses a short secret", () => {
    expect(() => unsubscribeToken("short", "w", "c")).toThrow();
  });
});
