// Admin › Managed sending's checklist: what's missing before managed sending
// can send, in plain words, from admin_managed_sending().
import { describe, expect, it } from "vitest";
import { domainDns, managedChecklist, managedReady, type ManagedSending, type PoolMailbox } from "./checklist";

const box = (o: Partial<PoolMailbox> = {}): PoolMailbox => ({
  id: "p1",
  address: "ann@send.example.com",
  domain: "send.example.com",
  provider: "gmail",
  display_name: null,
  has_password: true,
  smtp_host: null,
  smtp_port: null,
  imap_host: null,
  imap_port: null,
  daily_cap: 30,
  warmup_stage: 3,
  stage_changed_at: "2026-12-01T00:00:00Z",
  cap: 20,
  status: "active",
  status_reason: null,
  health: { connected: true, dns: { spf: "pass", dkim: "pass", dmarc: "pass", mx: "pass" } },
  last_synced_at: null,
  last_error: null,
  workspace: { id: "w1", name: "Acme", slug: "acme", mailbox_status: "active", has_postal_address: true },
  sent_today: 0,
  sent_7d: 0,
  bounced_7d: 0,
  complaints_7d: 0,
  ...o,
});

const state = (o: Partial<ManagedSending> = {}): ManagedSending => ({
  enabled: true,
  available: true,
  domain_daily_max: 150,
  mailbox_daily_max: 50,
  engine: { links_ready: true, links_relay: true, pool_ready: 1, pool_in_use: 1 },
  engine_checked_at: null,
  reacher: true,
  seeds: 2,
  warmup_enabled: false,
  mailboxes: [box()],
  suppressions: 0,
  ...o,
});

const byKey = (o: ManagedSending) => Object.fromEntries(managedChecklist(o).map((i) => [i.key, i]));

describe("managed sending checklist", () => {
  it("is ready when everything required is done (address checks and seeds are optional)", () => {
    expect(managedReady(managedChecklist(state()))).toBe(true);
    expect(managedReady(managedChecklist(state({ reacher: false, seeds: 0 })))).toBe(true);
    expect(byKey(state({ reacher: false })).reacher).toMatchObject({ state: "optional" });
  });

  it("names what's missing on a fresh install, and which steps are the Owner's outside climbOS", () => {
    const c = byKey(state({ mailboxes: [], engine: {}, reacher: false, seeds: 0 }));
    expect(c.mailboxes).toMatchObject({ state: "missing", owner: true });
    expect(c.mailboxes!.detail).toMatch(/app password/);
    expect(c.dns).toMatchObject({ state: "missing", detail: "No sending domains yet." });
    expect(c.links).toMatchObject({ state: "missing", href: "/admin/devices" });
    expect(managedReady(Object.values(c))).toBe(false);
  });

  it("flags refused passwords, failing DNS, missing postal addresses and the switch", () => {
    const c = byKey(
      state({
        enabled: false,
        mailboxes: [
          box({ health: { connected: false, dns: { spf: "pass", dkim: "fail", dmarc: "warn", mx: "pass" } } }),
          box({ id: "p2", address: "bob@send2.example.com", domain: "send2.example.com", health: {}, workspace: { id: "w2", name: "Beta", slug: "beta", mailbox_status: "active", has_postal_address: false } }),
        ],
      }),
    );
    expect(c.switch).toMatchObject({ state: "missing" });
    expect(c.signin).toMatchObject({ state: "attention", owner: true });
    expect(c.signin!.detail).toMatch(/ann@send\.example\.com refused/);
    expect(c.dns).toMatchObject({ state: "attention", owner: true, detail: "send.example.com: DKIM, DMARC not passing." });
    expect(c.address).toMatchObject({ state: "missing" });
    expect(c.address!.detail).toMatch(/Missing for Beta/);
  });

  it("checks DNS once per domain and ignores retired mailboxes", () => {
    expect(
      domainDns([
        box(),
        box({ id: "p2", health: { connected: true } }),
        box({ id: "p3", address: "x@old.example.com", domain: "old.example.com", status: "retired", health: {} }),
        box({ id: "p4", address: "y@new.example.com", domain: "new.example.com", health: {} }),
      ]),
    ).toEqual([
      { domain: "send.example.com", checked: true, failing: [] },
      { domain: "new.example.com", checked: false, failing: [] },
    ]);
  });
});
