import { describe, expect, it } from "vitest";
import { audience, filterPeople, needsLink, preview, type ContactRow } from "./journeys";
import { eventType } from "./resend-events";
import { signSvix, verifySvix } from "./svix";

const row = (over: Partial<ContactRow>): ContactRow => ({
  id: Math.random().toString(36).slice(2),
  full_name: "Ana Lee",
  email: "ana@example.com",
  phone: null,
  consent: "opted_in",
  kind: "consumer",
  unsubscribed_at: null,
  companies: null,
  ...over,
});

describe("journey audience", () => {
  it("counts who can be emailed and why the rest are blocked", () => {
    const people = [
      row({}),
      row({ email: "b@blocked.example" }),
      row({ consent: "none", email: "c@example.com" }),
      row({ unsubscribed_at: "2026-11-01T00:00:00Z", email: "d@example.com" }),
      row({ consent: "legitimate_interest", kind: "business", email: "e@biz.example" }),
      row({ id: "already", email: "f@example.com" }),
    ];
    const out = audience(people, "email", new Set(["blocked.example"]), new Set(["already"]));
    expect(out.eligible).toHaveLength(1);
    expect(out.enrolled).toBe(1);
    expect(out.blocked.map((b) => b.count).reduce((a, b) => a + b, 0)).toBe(4);
    expect(out.blocked.some((b) => b.reason.includes("suppression"))).toBe(true);
  });

  it("filters people like the People list", () => {
    const people = [row({ full_name: "Ana" }), row({ full_name: "Bo", kind: "business", consent: "customer" })];
    expect(filterPeople(people, { q: "bo", consent: "", kind: "" })).toHaveLength(1);
    expect(filterPeople(people, { q: "", consent: "customer", kind: "business" })).toHaveLength(1);
    expect(filterPeople(people, { q: "", consent: "", kind: "" })).toHaveLength(2);
  });

  it("previews with the footer, or says what's missing", () => {
    const step = { id: "s", waitHours: 0, channel: "email" as const, subject: "Hi {{firstName}}", body: "Shop at {{link}}" };
    const ok = preview(step, { business: "Acme", address: "1 High St", link: "https://acme.test", appUrl: "https://climbos.test" });
    expect(ok.ok && ok.subject).toBe("Hi Sam");
    expect(ok.ok && ok.text).toContain("1 High St");
    const noAddress = preview(step, { business: "Acme", address: null, link: "https://acme.test", appUrl: "https://climbos.test" });
    expect(!noAddress.ok && noAddress.error).toMatch(/postal address/);
    expect(needsLink([step])).toBe(true);
    expect(needsLink([{ body: "no link here" }])).toBe(false);
  });
});

describe("Resend webhooks", () => {
  const secret = `whsec_${Buffer.from("a-test-signing-key-of-some-length").toString("base64")}`;
  const now = new Date("2026-12-01T12:00:00Z");
  const ts = String(Math.floor(now.getTime() / 1000));

  it("accepts a valid Svix signature and rejects tampering, old timestamps and other secrets", () => {
    const body = '{"type":"email.bounced"}';
    const sig = signSvix(secret, "msg_1", ts, body);
    expect(verifySvix(secret, { id: "msg_1", timestamp: ts, signature: `v1,bogus ${sig}` }, body, now)).toBe(true);
    expect(verifySvix(secret, { id: "msg_1", timestamp: ts, signature: sig }, body + " ", now)).toBe(false);
    expect(verifySvix(secret, { id: "msg_2", timestamp: ts, signature: sig }, body, now)).toBe(false);
    expect(verifySvix(secret, { id: "msg_1", timestamp: ts, signature: sig }, body, new Date(now.getTime() + 10 * 60_000))).toBe(false);
    const other = `whsec_${Buffer.from("another-key").toString("base64")}`;
    expect(verifySvix(other, { id: "msg_1", timestamp: ts, signature: sig }, body, now)).toBe(false);
    expect(verifySvix(secret, { id: "msg_1", timestamp: ts, signature: null }, body, now)).toBe(false);
  });

  it("suppresses only permanent bounces and complaints", () => {
    expect(eventType({ type: "email.bounced", data: { bounce: { type: "Permanent" } } })).toBe("bounced");
    expect(eventType({ type: "email.bounced", data: { bounce: { type: "Transient" } } })).toBe("soft_bounced");
    expect(eventType({ type: "email.complained" })).toBe("complained");
    expect(eventType({ type: "contact.created" })).toBeNull();
  });
});
