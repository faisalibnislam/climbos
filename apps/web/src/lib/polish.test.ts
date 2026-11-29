import { describe, expect, it, vi } from "vitest";
import { expectedRecords, normaliseDomain, normaliseLocalPart, resendDomains, toStatus } from "./sending-domains";

vi.mock("server-only", () => ({}));

describe("sending domains", () => {
  it("accepts domains, addresses and URLs, and rejects the rest", () => {
    expect(normaliseDomain("Mail.Acme.co.uk")).toBe("mail.acme.co.uk");
    expect(normaliseDomain("hello@acme.com")).toBe("acme.com");
    expect(normaliseDomain("https://acme.com/about")).toBe("acme.com");
    expect(normaliseDomain("acme.com.")).toBe("acme.com");
    for (const bad of ["", "acme", "-acme.com", "acme..com", "acme.c0m", "ac me.com", `${"a".repeat(64)}.com`]) expect(normaliseDomain(bad)).toBeNull();
    expect(normaliseLocalPart(" Hello ")).toBe("hello");
    expect(normaliseLocalPart("hi there")).toBeNull();
    expect(normaliseLocalPart(".dot")).toBeNull();
    expect(toStatus("verified")).toBe("verified");
    expect(toStatus("weird")).toBe("pending");
    expect(expectedRecords("acme.com").map((r) => r.name)).toContain("resend._domainkey.acme.com");
  });

  it("talks to Resend's domains API and keeps only the fields it needs", async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, method: String(init.method), body: init.body as string | undefined });
      if (init.method === "DELETE" && url.endsWith("/bad")) return new Response(JSON.stringify({ message: "Not found" }), { status: 404 });
      return new Response(
        JSON.stringify({ id: "d_1", status: "not_started", records: [{ record: "DKIM", name: "resend._domainkey", type: "TXT", value: "p=abc", ttl: "Auto", status: "pending" }, { junk: true }] }),
      );
    }) as unknown as typeof fetch;
    const api = resendDomains("re_test", fake);
    const d = await api.create("acme.com");
    expect(d).toEqual({ id: "d_1", status: "not_started", records: [{ record: "DKIM", name: "resend._domainkey", type: "TXT", value: "p=abc", status: "pending" }] });
    expect(calls[0]).toMatchObject({ url: "https://api.resend.com/domains", method: "POST", body: JSON.stringify({ name: "acme.com" }) });
    await api.verify("d_1");
    expect(calls[1]).toMatchObject({ url: "https://api.resend.com/domains/d_1/verify", method: "POST" });
    await expect(api.remove("bad")).rejects.toThrow("Not found");
  });
});

describe("livoform responses", () => {
  it("reads answers into email, name, consent, text and a 1–5 rating", async () => {
    const { normaliseResponse, contactsToCreate, feedbackRows } = await import("./livoform");
    const r = normaliseResponse({
      id: 7,
      form_id: "f1",
      form_title: "Exit survey",
      submitted_at: "2026-11-20T10:00:00Z",
      answers: [
        { type: "email", value: " Ana@Example.com " },
        { type: "name", value: "Ana" },
        { type: "consent", value: true },
        { type: "rating", value: 8, max: 10 },
        { type: "long_text", value: "Delivery was slow." },
        { type: "text", value: "Lovely staff." },
      ],
    });
    expect(r).toMatchObject({ id: "7", formId: "f1", email: "ana@example.com", name: "Ana", consent: true, rating: 4, text: "Delivery was slow.\n\nLovely staff." });
    expect(normaliseResponse({ id: "x" })).toBeNull();
    expect(normaliseResponse({ id: "x", form_id: "f", submitted_at: "nope" })).toBeNull();

    const quiet = normaliseResponse({ id: "8", form_id: "f1", submitted_at: "2026-11-21T10:00:00Z", answers: [{ type: "email", value: "bo@example.com" }, { type: "nps", value: 9 }] })!;
    expect(quiet).toMatchObject({ consent: false, rating: 4.5, text: null });

    const contacts = contactsToCreate([r!, quiet, { ...quiet, id: "9" }], new Set(["known@example.com"]));
    expect(contacts.map((c) => [c.email, c.consent])).toEqual([
      ["ana@example.com", "opted_in"],
      ["bo@example.com", "none"],
    ]);
    expect(contacts[1]!.consent_at).toBeNull();

    const rows = feedbackRows([r!, quiet], new Map([["ana@example.com", "c1"]]));
    expect(rows).toEqual([
      { source: "livoform", external_id: "f1:7", contact_id: "c1", author: "Ana", rating: 4, text: "Delivery was slow.\n\nLovely staff.", created_at: "2026-11-20T10:00:00.000Z" },
    ]);
  });
});
