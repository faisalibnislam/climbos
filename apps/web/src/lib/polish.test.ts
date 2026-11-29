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
    expect(toStatus("partially_verified")).toBe("pending");
    expect(toStatus("partially_failed")).toBe("failed");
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
    // The shape GET /api/v2/forms/{id}/responses returns; answer types come from the form.
    const questions = new Map([
      ["q_email", { type: "email", title: "Email address", key: null }],
      ["q_consent", { type: "yes-no", title: "Can we email you news and offers?", key: null }],
      ["q_first", { type: "yes-no", title: "First time with us?", key: null }],
      ["q_rate", { type: "rating", title: "How was it?", key: null }],
      ["q_long", { type: "long-text", title: "What could be better?", key: null }],
      ["q_short", { type: "short-text", title: "Anything else?", key: null }],
      ["q_nps", { type: "scale", title: "How likely are you to recommend us?", key: null }],
    ]);
    const r = normaliseResponse(
      {
        id: "7",
        formId: "f1",
        submittedAt: "2026-11-20T10:00:00Z",
        complete: true,
        respondent: { name: "Ana", email: null, phone: null, company: null },
        answers: [
          { questionId: "q_email", key: null, question: "Email address", value: " Ana@Example.com " },
          { questionId: "q_consent", key: null, question: "Can we email you news and offers?", value: "Yes" },
          { questionId: "q_first", key: null, question: "First time with us?", value: "Yes" },
          { questionId: "q_rate", key: null, question: "How was it?", value: "4" },
          { questionId: "q_long", key: null, question: "What could be better?", value: "Delivery was slow." },
          { questionId: "q_short", key: null, question: "Anything else?", value: "Lovely staff." },
        ],
      },
      questions,
      "Exit survey",
    );
    expect(r).toMatchObject({ id: "7", formId: "f1", formTitle: "Exit survey", email: "ana@example.com", name: "Ana", consent: true, rating: 4, text: "Delivery was slow.\n\nLovely staff." });
    expect(normaliseResponse({ id: "x" })).toBeNull();
    expect(normaliseResponse({ id: "x", formId: "f", submittedAt: "nope" })).toBeNull();
    // Unfinished responses are skipped.
    expect(normaliseResponse({ id: "x", formId: "f", submittedAt: "2026-11-20T10:00:00Z", complete: false, answers: [] })).toBeNull();

    const quiet = normaliseResponse(
      {
        id: "8",
        formId: "f1",
        submittedAt: "2026-11-21T10:00:00Z",
        complete: true,
        respondent: { name: null, email: "bo@example.com" },
        answers: [
          { questionId: "q_first", question: "First time with us?", value: "Yes" },
          { questionId: "q_nps", question: "How likely are you to recommend us?", value: "9" },
        ],
      },
      questions,
    )!;
    expect(quiet).toMatchObject({ consent: false, rating: 4.5, text: null, email: "bo@example.com" });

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

describe("livoform oauth", () => {
  it("uses climbOS's metadata document as client_id, PKCE S256 and the v2 resource", async () => {
    vi.stubEnv("APP_URL", "https://climbos.app");
    vi.stubEnv("LIVOFORM_CLIENT_ID", "");
    vi.stubEnv("LIVOFORM_URL", "");
    vi.stubEnv("CONNECTIONS_KEY", "k");
    const { createHash } = await import("node:crypto");
    const lf = await import("./livoform");
    expect(lf.livoformConfigured()).toBe(true);
    const doc = lf.metadataDocumentUrl()!;
    expect(doc).toBe("https://climbos.app/api/connections/livoform/client");
    expect(lf.clientMetadata(doc)).toMatchObject({ client_id: doc, redirect_uris: ["https://climbos.app/api/connections/livoform/callback"], token_endpoint_auth_method: "none" });

    const { verifier, challenge } = lf.pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    const u = new URL(lf.authUrl(lf.livoformRedirectUri("http://ignored"), "st", challenge));
    expect(u.origin + u.pathname).toBe("https://livoform.com/oauth/authorize");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      client_id: doc,
      redirect_uri: "https://climbos.app/api/connections/livoform/callback",
      response_type: "code",
      scope: "forms:read responses:read",
      code_challenge_method: "S256",
      resource: "https://livoform.com/api/v2",
    });
    expect(lf.issuerOk("https://livoform.com")).toBe(true);
    expect(lf.issuerOk("https://evil.example")).toBe(false);

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ access_token: "lf_at_x", token_type: "Bearer", expires_in: 3600, refresh_token: "lf_rt_y", scope: "forms:read responses:read" })));
    vi.stubGlobal("fetch", fetchMock);
    const t = await lf.exchangeCode("c0de", "https://climbos.app/api/connections/livoform/callback", verifier);
    expect(t.refresh_token).toBe("lf_rt_y");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://livoform.com/oauth/token");
    const body = Object.fromEntries(new URLSearchParams(String(init.body)));
    expect(body).toEqual({ grant_type: "authorization_code", code: "c0de", redirect_uri: "https://climbos.app/api/connections/livoform/callback", client_id: doc, code_verifier: verifier, resource: "https://livoform.com/api/v2" });
    expect(body).not.toHaveProperty("client_secret");

    // Local development: no public https, so a registered client id is needed.
    vi.stubEnv("APP_URL", "http://localhost:3101");
    expect(lf.livoformConfigured()).toBe(false);
    vi.stubEnv("LIVOFORM_CLIENT_ID", "fkc_abc");
    expect(lf.livoformClientId()).toBe("fkc_abc");
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("pages responses with since and next, drops the one at `since`, and reads types from the form", async () => {
    vi.stubEnv("LIVOFORM_URL", "");
    const lf = await import("./livoform");
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        seen.push(url);
        if (url.endsWith("/api/v2/forms/f1")) return new Response(JSON.stringify({ id: "f1", title: "Survey", questions: [{ id: "q1", type: "long-text", title: "Tell us" }] }));
        const u = new URL(url);
        const row = (id: string, at: string) => ({ id, formId: "f1", submittedAt: at, complete: true, respondent: { email: `${id}@x.co` }, answers: [{ questionId: "q1", value: `text ${id}` }] });
        if (!u.searchParams.get("cursor")) return new Response(JSON.stringify({ data: [row("r3", "2026-11-22T00:00:00Z")], next: "c2" }));
        return new Response(JSON.stringify({ data: [row("r2", "2026-11-21T00:00:00Z"), row("r1", "2026-11-20T00:00:00Z")], next: null }));
      }),
    );
    const out = await lf.listResponses("tok", "f1", "2026-11-20T00:00:00.000Z");
    expect(out.map((r) => [r.id, r.text, r.formTitle])).toEqual([["r2", "text r2", "Survey"], ["r3", "text r3", "Survey"]]);
    const first = new URL(seen[1]!);
    expect(first.pathname).toBe("/api/v2/forms/f1/responses");
    expect(Object.fromEntries(first.searchParams)).toEqual({ limit: "100", since: "2026-11-20T00:00:00.000Z" });
    expect(new URL(seen[2]!).searchParams.get("cursor")).toBe("c2");
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
});
