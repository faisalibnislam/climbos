import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { onAppScheme, SCHEME_STAND_IN, schemeFetch, withoutRealtime } from "./client";

describe("the window's Supabase client", () => {
  it("never opens a realtime socket: channels report CLOSED at once, so callers poll", async () => {
    const realChannel = vi.fn();
    const c = withoutRealtime({ channel: realChannel, removeChannel: vi.fn() } as unknown as SupabaseClient);
    const status = vi.fn();
    const ch = c.channel("job_request:1").on("postgres_changes" as never, {} as never, () => {}).subscribe(status);
    expect(status).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(status).toHaveBeenCalledWith("CLOSED");
    expect(realChannel).not.toHaveBeenCalled();
    expect(await c.removeChannel(ch)).toBe("ok");
  });
});

describe("the client on the shell's climbos:// scheme", () => {
  it("sends supabase-js's calls to the page's own scheme and leaves other addresses alone", async () => {
    const seen: string[] = [];
    const base = vi.fn(async (input: RequestInfo | URL) => {
      seen.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return new Response("[]");
    }) as unknown as typeof fetch;
    const f = schemeFetch("climbos://localhost", base);
    await f(`${SCHEME_STAND_IN}/rest/v1/companies?select=id`, { method: "GET" });
    await f(new Request(`${SCHEME_STAND_IN}/auth/v1/user`));
    await f("https://example.com/logo.png");
    expect(seen).toEqual(["climbos://localhost/rest/v1/companies?select=id", "climbos://localhost/auth/v1/user", "https://example.com/logo.png"]);
  });

  it("is only used on climbos:// pages", () => {
    expect(onAppScheme()).toBe(false);
  });
});
