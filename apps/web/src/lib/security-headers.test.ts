import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, securityHeaderRoutes, securityHeaders } from "./security-headers";

const env = {
  NODE_ENV: "production",
  NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
  NEXT_PUBLIC_SENTRY_DSN: "https://key@errors.example.com/1",
};

describe("security headers", () => {
  it("allows Supabase over https and wss, and GlitchTip", () => {
    const csp = contentSecurityPolicy(env);
    expect(csp).toContain("connect-src 'self' https://abc.supabase.co wss://abc.supabase.co https://errors.example.com");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toContain("key@");
  });

  it("lets the demo form post to the relay, on the website only", () => {
    expect(contentSecurityPolicy(env)).toMatch(/connect-src [^;]*https:\/\/sync\.climbos\.app/);
    expect(contentSecurityPolicy({ ...env, NEXT_PUBLIC_DEMO_REQUEST_URL: "http://localhost:8787/v1/demo-requests" })).toMatch(/connect-src [^;]*http:\/\/localhost:8787/);
    expect(contentSecurityPolicy({ NODE_ENV: "production", NEXT_PUBLIC_CLIMBOS_LOCAL: "1" })).not.toContain("sync.climbos.app");
  });

  it("lets browser-made media previews play", () => {
    expect(contentSecurityPolicy(env)).toContain("media-src 'self' blob: https:");
  });

  it("sends HSTS outside development only", () => {
    expect(securityHeaders(env).some((h) => h.key === "Strict-Transport-Security")).toBe(true);
    expect(securityHeaders({ NODE_ENV: "development" }).some((h) => h.key === "Strict-Transport-Security")).toBe(false);
    expect(contentSecurityPolicy({ NODE_ENV: "development" })).toContain("'unsafe-eval'");
  });

  it("lets only the page editor be framed, by climbOS itself", () => {
    const [all, editor] = securityHeaderRoutes(env);
    expect(all.headers.find((h) => h.key === "X-Frame-Options")?.value).toBe("DENY");
    expect(editor.source).toBe("/app/:slug/pages/:id/edit");
    expect(editor.headers.find((h) => h.key === "Content-Security-Policy")?.value).toContain("frame-ancestors 'self'");
  });
});

describe("security headers in the Mac app build", () => {
  const local = { NODE_ENV: "production", NEXT_PUBLIC_CLIMBOS_LOCAL: "1" };

  it("doesn't upgrade requests to https or send HSTS (the app serves plain http on 127.0.0.1)", () => {
    expect(contentSecurityPolicy(local)).not.toContain("upgrade-insecure-requests");
    expect(securityHeaders(local).map((h) => h.key)).not.toContain("Strict-Transport-Security");
  });

  it("still does on the website", () => {
    expect(contentSecurityPolicy({ NODE_ENV: "production" })).toContain("upgrade-insecure-requests");
    expect(securityHeaders({ NODE_ENV: "production" }).map((h) => h.key)).toContain("Strict-Transport-Security");
  });
});
