import { beforeEach, describe, expect, it, vi } from "vitest";

// Next's cache functions, recorded. The "use cache" directive itself is a plain
// string outside Next, so each call runs the body and we check what it tagged.
const next = vi.hoisted(() => ({ cacheTag: vi.fn(), cacheLife: vi.fn(), updateTag: vi.fn(), refresh: vi.fn() }));
vi.mock("next/cache", () => next);
vi.mock("server-only", () => ({}));

// A service-role client whose platform_settings / platform_secrets reads return `rows`.
const db = vi.hoisted(() => ({ rows: {} as Record<string, { data: unknown; error: unknown }>, reads: [] as string[], enabled: true }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    if (!db.enabled) return null;
    return {
      from(table: string) {
        db.reads.push(table);
        const result = db.rows[table] ?? { data: [], error: null };
        const q = { select: () => q, in: () => q, eq: () => q, then: (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok) };
        return q;
      },
    };
  },
}));

// The user's own client, for the admin actions: every rpc succeeds.
const rpc = vi.hoisted(() => vi.fn(async () => ({ data: null, error: null })));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "u1", email: "staff@example.com" }),
  createClient: async () => ({ rpc }),
}));

const cache = await import("./platform-cache");

beforeEach(() => {
  for (const f of Object.values(next)) f.mockClear();
  rpc.mockClear();
  db.rows = {};
  db.reads = [];
  db.enabled = true;
});

describe("platformSettings", () => {
  it("reads the known settings once, tagged platform-settings, for hours", async () => {
    db.rows.platform_settings = {
      data: [
        { key: "outreach_managed_enabled", value: false },
        { key: "quiet_hours_default", value: { start: 22, end: 7 } },
        { key: "bootstrap_admin_emails", value: ["a@example.com"] },
      ],
      error: null,
    };
    const s = await cache.platformSettings();
    expect(s).toEqual({ outreach_managed_enabled: false, quiet_hours_default: { start: 22, end: 7 } });
    expect(next.cacheTag).toHaveBeenCalledWith(cache.PLATFORM_SETTINGS_TAG);
    expect(next.cacheLife).toHaveBeenCalledWith("hours");
    expect(db.reads).toEqual(["platform_settings"]);
  });

  it("keeps a failed read for seconds only, and falls back to nothing", async () => {
    db.rows.platform_settings = { data: null, error: { message: "timeout" } };
    expect(await cache.platformSettings()).toEqual({});
    expect(next.cacheLife).toHaveBeenCalledWith("seconds");
  });

  it("works without a service-role key (managed sending stays off)", async () => {
    db.enabled = false;
    expect(await cache.platformSettings()).toEqual({});
    expect(next.cacheLife).toHaveBeenCalledWith("minutes");
  });
});

describe("activePlatformProviders", () => {
  it("lists providers with an active key, de-duplicated, never the keys", async () => {
    db.rows.platform_secrets = { data: [{ provider: "openai" }, { provider: "anthropic" }, { provider: "openai" }], error: null };
    expect(await cache.activePlatformProviders()).toEqual(["anthropic", "openai"]);
    expect(next.cacheTag).toHaveBeenCalledWith(cache.PLATFORM_SECRETS_TAG);
    expect(next.cacheLife).toHaveBeenCalledWith("hours");
  });
});

describe("invalidation", () => {
  it("maps each admin write to the tag it makes stale", () => {
    expect(cache.tagsForAdminWrite("admin_set_setting")).toEqual([cache.PLATFORM_SETTINGS_TAG]);
    expect(cache.tagsForAdminWrite("admin_set_outreach_limits")).toEqual([cache.PLATFORM_SETTINGS_TAG]);
    for (const fn of ["admin_add_secret", "admin_rotate_secret", "admin_set_secret_active"]) {
      expect(cache.tagsForAdminWrite(fn)).toEqual([cache.PLATFORM_SECRETS_TAG]);
    }
    expect(cache.tagsForAdminWrite("admin_set_plan")).toEqual([]);
  });

  it("saving a setting in the admin console expires platform-settings", async () => {
    const { saveSetting } = await import("@/app/admin-actions");
    const fd = new FormData();
    fd.set("key", "outreach_managed_enabled");
    fd.set("value", "false");
    expect(await saveSetting(undefined, fd)).toEqual({ ok: "Setting saved." });
    expect(rpc).toHaveBeenCalledWith("admin_set_setting", { key_in: "outreach_managed_enabled", value_in: false });
    expect(next.updateTag).toHaveBeenCalledWith(cache.PLATFORM_SETTINGS_TAG);
  });

  it("turning a platform key off expires platform-secrets", async () => {
    const { setSecretActive } = await import("@/app/admin-actions");
    const fd = new FormData();
    fd.set("id", "3f2b6a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b");
    fd.set("active", "false");
    await setSecretActive(undefined, fd);
    expect(next.updateTag).toHaveBeenCalledWith(cache.PLATFORM_SECRETS_TAG);
    expect(next.updateTag).not.toHaveBeenCalledWith(cache.PLATFORM_SETTINGS_TAG);
  });

  it("saving the sending limits expires platform-settings", async () => {
    const { saveAllSendingLimits } = await import("@/app/admin-actions");
    const fd = new FormData();
    for (const [k, v] of Object.entries({ journey_daily_cap: "50", outreach_daily_default: "10", outreach_daily_max: "100", quiet_start: "21", quiet_end: "8" })) fd.set(k, v);
    expect(await saveAllSendingLimits(undefined, fd)).toEqual({ ok: "Limits saved. They apply to every workspace." });
    expect(next.updateTag).toHaveBeenCalledWith(cache.PLATFORM_SETTINGS_TAG);
  });

  it("a failed write expires nothing", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "Owners only." } } as never);
    const { saveSetting } = await import("@/app/admin-actions");
    const fd = new FormData();
    fd.set("key", "signups_open");
    fd.set("value", "true");
    expect(await saveSetting(undefined, fd)).toEqual({ error: "Owners only." });
    expect(next.updateTag).not.toHaveBeenCalled();
  });
});

describe("readers", () => {
  it("managed outreach reads the cached setting", async () => {
    db.rows.platform_settings = { data: [{ key: "outreach_managed_enabled", value: true }], error: null };
    const { managedOutreachEnabled } = await import("./outreach-managed");
    expect(await managedOutreachEnabled()).toBe(true);
    expect(next.cacheTag).toHaveBeenCalledWith(cache.PLATFORM_SETTINGS_TAG);
  });
});
