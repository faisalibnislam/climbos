// @vitest-environment jsdom
// Admin › Websites: adding a site sends the right settings (and checks them
// first), the snippet shows the relay's address, and the live status reads
// the relay's answer in words ("We received an event 12 s ago", waiting,
// refused origins, unreachable). Fixture values only.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  saveSite: vi.fn(async (_: unknown, _fd: FormData) => ({ ok: "Website added." })),
  saveSiteSettings: vi.fn(async () => ({ ok: true as const })),
  removeSite: vi.fn(async () => ({ ok: "Removed" })),
  saveSiteBands: vi.fn(async () => ({ ok: true as const })),
}));
vi.mock("@/app/site-actions", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

import { UIProvider } from "@/components/ui";
import { AddSiteForm, SiteCard, ago, describeStatus, type SiteValues } from "./websites-ui";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  actions.saveSite.mockClear();
});

const relay = (o: Record<string, unknown> = {}) => ({ registered: true, queued: 0, lastEventAt: null, accepted: 0, rejected: {}, lastRejectedOrigin: null, ...o });
type StatusArg = Parameters<typeof describeStatus>[0];
const status = (o: Record<string, unknown> = {}): StatusArg => ({ relay: relay(), synced: "2026-12-01T00:00:00Z", error: null, pulledAt: null, pulls: true, ...o }) as StatusArg;

describe("status in words", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  it("says when the last event arrived", () => {
    expect(describeStatus(status({ relay: relay({ lastEventAt: now - 12_000 }) }), now)).toMatchObject({ tone: "good", text: "We received an event 12 s ago" });
    expect(describeStatus(status({ relay: relay({ lastEventAt: now - 5_000, queued: 3 }), pulls: false }), now).detail).toBe("3 waiting for your sending Mac.");
    expect(ago(now - 3 * 3600_000, now)).toBe("3 h ago");
  });
  it("waiting, refused origins, not live, unreachable", () => {
    expect(describeStatus(status(), now)).toMatchObject({ tone: "busy", text: "Waiting for the first event" });
    expect(describeStatus(status({ relay: relay({ rejected: { origin: 2 }, lastRejectedOrigin: "staging.example.test" }) }), now)).toMatchObject({
      tone: "warn",
      detail: "2 events came from staging.example.test, which isn't one of this site's domains.",
    });
    expect(describeStatus(status({ relay: relay({ registered: false }) }), now).text).toBe("Not live yet");
    expect(describeStatus(status({ relay: null, relayError: "climbOS cloud answered 500" }), now)).toMatchObject({ tone: "bad", detail: "climbOS cloud answered 500" });
  });
});

describe("AddSiteForm", () => {
  it("checks the settings first, then sends them", async () => {
    render(<AddSiteForm workspaces={[{ value: "11111111-1111-1111-1111-111111111111", label: "Fixture" }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Add website" }));
    expect(await screen.findByText("Give the website a name.")).toBeTruthy();
    expect(actions.saveSite).not.toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText("Main website"), { target: { value: "Fixture site" } });
    fireEvent.change(screen.getByPlaceholderText("example.com"), { target: { value: "fixture.test, shop.fixture.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Add a rule" }));
    fireEvent.change(screen.getByLabelText("Path"), { target: { value: "/plans" } });
    fireEvent.click(screen.getByRole("button", { name: "Add website" }));
    await waitFor(() => expect(actions.saveSite).toHaveBeenCalledTimes(1));
    const fd = actions.saveSite.mock.calls[0]![1];
    expect(Object.fromEntries(fd.entries())).toMatchObject({
      workspace: "11111111-1111-1111-1111-111111111111",
      name: "Fixture site",
      domains: "fixture.test, shop.fixture.test",
      consent: "banner",
      strict: "on",
      add_contacts: "on",
      form_cap: "50",
      retention: "90",
      rule_prefix_0: "/plans",
      rule_kind_0: "pricing",
    });
  });
});

describe("SiteCard", () => {
  const site: SiteValues = {
    id: "22222222-2222-2222-2222-222222222222",
    workspace_id: "11111111-1111-1111-1111-111111111111",
    name: "Fixture site",
    domains: ["fixture.test"],
    site_key: `cs_${"a".repeat(32)}`,
    consent_mode: "external",
    strict: true,
    page_rules: [],
    add_contacts: true,
    retention_days: 90,
    banner_text: null,
    policy_url: null,
    last_event_at: null,
    relay_error: null,
  };
  it("shows the snippet with the relay's address and the live status", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ ...status({ relay: relay({ lastEventAt: Date.now() - 2_000 }) }), base: "http://127.0.0.1:8787" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(
      <UIProvider>
        <SiteCard site={site} workspaceName={null} />
      </UIProvider>,
    );
    expect(await screen.findByText(/We received an event \d s ago/)).toBeTruthy();
    expect(fetchMock.mock.calls[0]![0]).toBe("/__climbos/sites/status");
    await waitFor(() => expect((screen.getByLabelText("Snippet") as HTMLTextAreaElement).value).toContain('src="http://127.0.0.1:8787/site/cs_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.js"'));
    expect(screen.getByText("Your consent tool")).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("shows the daily limit on people from forms and how many it held back today", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...status({ relay: relay({}) }), base: "http://127.0.0.1:8787" }), { status: 200 })));
    const today = new Date().toISOString().slice(0, 10);
    render(
      <UIProvider>
        <SiteCard site={{ ...site, form_contacts_daily_max: 20, form_contacts_day: today, form_contacts_held: 3 }} workspaceName={null} />
      </UIProvider>,
    );
    expect(((await screen.findByLabelText("People added from forms a day")) as HTMLInputElement).value).toBe("20");
    expect(screen.getByText(/3 people weren't added from forms today: the daily limit was reached/)).toBeTruthy();
    vi.unstubAllGlobals();
  });
});
