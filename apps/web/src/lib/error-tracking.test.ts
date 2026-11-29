import { describe, expect, it } from "vitest";
import { scrubBreadcrumb, scrubEvent, scrubText, sentryOptions, stripQuery } from "./error-tracking";

describe("error tracking scrubber", () => {
  it("removes emails, URL credentials and query strings from text", () => {
    const s = scrubText("failed for jo.doe+x@example.co.uk at https://u:p@db.example.com/x?token=abc and /app/acme?tab=team");
    expect(s).not.toContain("jo.doe");
    expect(s).not.toContain("u:p");
    expect(s).not.toContain("token=abc");
    expect(s).not.toContain("tab=team");
    expect(s).toContain("[email]");
    expect(s).toContain("/app/acme");
  });

  it("drops query and fragment from URLs", () => {
    expect(stripQuery("https://climbos.app/u/abc?sig=1#x")).toBe("https://climbos.app/u/abc");
  });

  it("keeps only safe parts of the request and the user id", () => {
    const e = scrubEvent({
      message: "hi a@b.co",
      user: { id: "u1", email: "a@b.co", ip_address: "1.2.3.4" },
      request: {
        url: "https://climbos.app/api/x?code=secret",
        headers: { Authorization: "Bearer t", Cookie: "sb=1", "User-Agent": "UA", "X-Forwarded-For": "1.2.3.4" },
        cookies: { sb: "1" },
        data: { password: "x" },
        query_string: "code=secret",
      },
      extra: { api_key: "k", note: "mail me at z@z.io", nested: { refresh_token: "r" } },
      exception: { values: [{ value: "bad z@z.io", stacktrace: { frames: [{ filename: "a.ts", vars: { secret: 1 } }] } }] },
    });
    expect(e.user).toEqual({ id: "u1" });
    expect(e.request).toEqual({ url: "https://climbos.app/api/x", headers: { "User-Agent": "UA" } });
    expect(e.message).toBe("hi [email]");
    expect(e.extra).toEqual({ api_key: "[redacted]", note: "mail me at [email]", nested: { refresh_token: "[redacted]" } });
    expect(e.exception?.values?.[0]).toEqual({ value: "bad [email]", stacktrace: { frames: [{ filename: "a.ts" }] } });
  });

  it("scrubs breadcrumb URLs and secret data", () => {
    const b = scrubBreadcrumb({ message: "GET /x?y=1", data: { url: "https://a.io/p?k=1", authorization: "x", status_code: 500 } });
    expect(b).toEqual({ message: "GET /x", data: { url: "https://a.io/p", authorization: "[redacted]", status_code: 500 } });
  });

  it("turns off the SDK's own collection of personal data", () => {
    const o = sentryOptions("https://key@glitchtip.example/1", undefined);
    expect(o.environment).toBe("production");
    expect(o.tracesSampleRate).toBe(0);
    expect(o.dataCollection).toMatchObject({ userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false });
  });
});
