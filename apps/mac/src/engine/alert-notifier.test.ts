// macOS alert notifications from the engine, with the shell mocked: the request the
// shell gets (title, body, the page to open), High and above only, grouping, the
// person's Mac switch and mute, the first run starting from now, and once per alert.
import { describe, expect, it } from "vitest";
import { APPROVALS_CURSOR_KEY, approvalNotification, CURSOR_KEY, notifyNewAlerts, notifyNewApprovals } from "./alert-notifier";

type Row = { id: string; slug: string; type: string; level: string; title: string; body: string | null; link: string; created_at: string };

function fakeDb(alerts: Row[], opts: { macOn?: boolean } = {}) {
  const settings = new Map<string, string>();
  let clock = "2026-12-01T09:00:00Z";
  const query = async (text: string, params: unknown[] = []) => {
    if (text.startsWith("select now()")) return { rows: [{ now: clock }] };
    if (text.includes("from climbos_local.settings")) return { rows: settings.has(String(params[0])) ? [{ value: settings.get(String(params[0])) }] : [] };
    if (text.includes("insert into climbos_local.settings")) {
      settings.set(String(params[0]), String(params[1]));
      return { rows: [] };
    }
    if (text.includes("from public.intel_alerts")) {
      const [, from, to] = params as string[];
      return { rows: alerts.filter((a) => a.created_at > from! && a.created_at <= to!) };
    }
    if (text.includes("alert_channel_on")) return { rows: [{ on: opts.macOn ?? true }] };
    throw new Error(`unexpected query: ${text}`);
  };
  return { query, settings, tick: (at: string) => (clock = at) };
}

function fakeShell() {
  const requests: { command: string; params: unknown }[] = [];
  return {
    requests,
    shell: {
      available: true,
      request: async <T>(command: string, params?: unknown) => {
        requests.push({ command, params });
        return null as T;
      },
    },
  };
}

const alert = (id: string, level: string, at: string): Row => ({ id, slug: "fixture-co", type: "funding", level, title: `Fixture ${id} raised money`, body: "Seed round", link: `/app/fixture-co/leads/companies/${id}`, created_at: at });

describe("macOS alert notifications", () => {
  it("start from now, then ask the shell to show High and above, each once, opening the company", async () => {
    const db = fakeDb([alert("a", "high", "2026-12-01T08:00:00Z"), alert("b", "high", "2026-12-01T09:00:30Z"), alert("c", "medium", "2026-12-01T09:00:40Z")]);
    const { shell, requests } = fakeShell();
    const deps = { query: db.query, shell, userId: () => "user-1" };
    expect(await notifyNewAlerts(deps)).toBe(0); // first run: cursor set, the 08:00 alert stays in the bell
    expect(db.settings.get(CURSOR_KEY)).toBe("2026-12-01T09:00:00Z");
    db.tick("2026-12-01T09:01:00Z");
    expect(await notifyNewAlerts(deps)).toBe(1);
    expect(requests).toEqual([{ command: "notify", params: { title: "Fixture b raised money", body: "Seed round", link: "/app/fixture-co/leads/companies/b" } }]);
    db.tick("2026-12-01T09:02:00Z");
    expect(await notifyNewAlerts(deps)).toBe(0);
    expect(requests).toHaveLength(1);
  });

  it("many at once become one notification that opens the alerts list", async () => {
    const db = fakeDb(["1", "2", "3", "4", "5"].map((i) => alert(i, "very_high", `2026-12-01T09:00:1${i}Z`)));
    const { shell, requests } = fakeShell();
    db.settings.set(CURSOR_KEY, "2026-12-01T08:59:00Z");
    db.tick("2026-12-01T09:01:00Z");
    expect(await notifyNewAlerts({ query: db.query, shell, userId: () => "user-1" })).toBe(1);
    expect(requests[0]).toEqual({ command: "notify", params: { title: "5 new alerts", body: "Fixture 1 raised money; Fixture 2 raised money and 3 more", link: "/app/fixture-co/leads/signals?view=alerts" } });
  });

  it("nothing when the person turned Mac alerts off or muted them, nobody is signed in, or there is no shell", async () => {
    const rows = [alert("a", "very_high", "2026-12-01T09:00:30Z")];
    const off = fakeDb(rows, { macOn: false });
    off.settings.set(CURSOR_KEY, "2026-12-01T08:00:00Z");
    off.tick("2026-12-01T09:01:00Z");
    const s1 = fakeShell();
    expect(await notifyNewAlerts({ query: off.query, shell: s1.shell, userId: () => "user-1" })).toBe(0);
    expect(s1.requests).toEqual([]);
    const s2 = fakeShell();
    expect(await notifyNewAlerts({ query: fakeDb(rows).query, shell: s2.shell, userId: () => null })).toBe(0);
    expect(await notifyNewAlerts({ query: fakeDb(rows).query, shell: { ...s2.shell, available: false }, userId: () => "user-1" })).toBe(0);
    expect(s2.requests).toEqual([]);
  });
});

describe("approval notifications", () => {
  type Approval = { id: string; slug: string; title: string; summary: string | null; cost_cents: number; created_at: string };
  function approvalsDb(rows: Approval[], opts: { macOn?: boolean } = {}) {
    const settings = new Map<string, string>();
    let clock = "2026-12-01T09:00:00Z";
    const seen: unknown[][] = [];
    const query = async (text: string, params: unknown[] = []) => {
      if (text.startsWith("select now()")) return { rows: [{ now: clock }] };
      if (text.includes("from climbos_local.settings")) return { rows: settings.has(String(params[0])) ? [{ value: settings.get(String(params[0])) }] : [] };
      if (text.includes("insert into climbos_local.settings")) {
        settings.set(String(params[0]), String(params[1]));
        return { rows: [] };
      }
      if (text.includes("from public.approvals")) {
        seen.push(params);
        // Only Owners and Admins, and never for what they asked for themselves (the query says so).
        expect(text).toContain("team_role_of($1) in ('owner', 'admin')");
        expect(text).toContain("requested_by is distinct from $1");
        const [, from, to] = params as string[];
        return { rows: rows.filter((a) => a.created_at > from! && a.created_at <= to!) };
      }
      if (text.includes("alert_channel_on")) return { rows: [{ on: opts.macOn ?? true }] };
      throw new Error(`unexpected query: ${text}`);
    };
    return { query, settings, seen, tick: (at: string) => (clock = at) };
  }
  const id = "0b8f6a2e-6c1d-4f2a-9a57-3d2b1c0e9f11";

  it("show what is being approved, with its own cursor, once each", async () => {
    const db = approvalsDb([{ id, slug: "fixture-co", title: "Send 12 emails to Fixture Co", summary: "Cold email to the marketing lead", cost_cents: 250, created_at: "2026-12-01T09:00:30Z" }]);
    const { shell, requests } = fakeShell();
    const deps = { query: db.query, shell, userId: () => "user-1" };
    expect(await notifyNewApprovals(deps)).toBe(0);
    expect(db.settings.get(APPROVALS_CURSOR_KEY)).toBe("2026-12-01T09:00:00Z");
    expect(db.settings.has(CURSOR_KEY)).toBe(false);
    db.tick("2026-12-01T09:01:00Z");
    expect(await notifyNewApprovals(deps)).toBe(1);
    expect(requests).toEqual([
      {
        command: "notify",
        params: {
          title: "Approval needed: Send 12 emails to Fixture Co",
          body: "Cold email to the marketing lead\nCosts about $2.50",
          link: "/app/fixture-co/approvals",
          kind: "approval",
          approvalId: id,
          slug: "fixture-co",
        },
      },
    ]);
    db.tick("2026-12-01T09:02:00Z");
    expect(await notifyNewApprovals(deps)).toBe(0);
  });

  it("respect the Mac switch", async () => {
    const db = approvalsDb([{ id, slug: "fixture-co", title: "Publish the page", summary: null, cost_cents: 0, created_at: "2026-12-01T09:00:30Z" }], { macOn: false });
    const { shell, requests } = fakeShell();
    const deps = { query: db.query, shell, userId: () => "user-1" };
    await notifyNewApprovals(deps);
    db.tick("2026-12-01T09:01:00Z");
    expect(await notifyNewApprovals(deps)).toBe(0);
    expect(requests).toEqual([]);
    expect(approvalNotification({ id, slug: "s", title: "Publish the page", summary: null, cost_cents: 0 }).body).toBe("No cost");
  });
});
