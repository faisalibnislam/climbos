import { describe, expect, it, vi } from "vitest";
import { makeDeliverNotificationEmails, notificationEmail, type ClaimedEmail } from "./notification-emails";

const row = (over: Partial<ClaimedEmail> = {}): ClaimedEmail => ({
  id: "n1",
  user_id: "u1",
  kind: "approval.requested",
  title: "Approval needed: Spring outreach",
  body: "12 people, from your own mailbox",
  link: "/app/acme/approvals",
  email: "ann@acme.test",
  name: "Ann Lee",
  ...over,
});

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: vi.fn() };
const ctx = { log, attempts: 1, maxAttempts: 1 } as never;

function db(rows: ClaimedEmail[]) {
  const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows }));
  return { db: { asService: async <T>(fn: (q: { query: typeof query }) => Promise<T>) => fn({ query }) } as never, query };
}

describe("notification emails", () => {
  it("writes a short message with a link and the settings page", () => {
    const m = notificationEmail(row(), "https://climbos.app");
    expect(m.subject).toBe("Approval needed: Spring outreach");
    expect(m.text).toContain("Hi Ann,");
    expect(m.text).toContain("Open it: https://climbos.app/app/acme/approvals");
    expect(m.text).toContain("https://climbos.app/app/acme/settings/notifications");
    expect(notificationEmail(row({ link: "//evil.test", name: null }), "https://climbos.app").text).toContain("Open it: https://climbos.app/app\n");
  });

  it("does nothing (and claims nothing) until sending is set up", async () => {
    const { db: d, query } = db([row()]);
    const fetch = vi.fn();
    await makeDeliverNotificationEmails({ db: d, apiKey: "k", appUrl: "https://climbos.app", fetch })(null, ctx);
    expect(query).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends each claimed notification once, keyed by its id", async () => {
    const { db: d, query } = db([row(), row({ id: "n2", email: "bob@acme.test" })]);
    const fetch = vi.fn(async () => new Response(JSON.stringify({ id: "e" }), { status: 200 }));
    await makeDeliverNotificationEmails({ db: d, apiKey: "k", from: "climbOS <n@climbos.app>", appUrl: "https://climbos.app", fetch })(null, ctx);
    expect(query.mock.calls[0]![0]).toContain("claim_notification_deliveries('email'");
    expect(fetch).toHaveBeenCalledTimes(2);
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe("notification-n1");
    expect(JSON.parse(String(init.body))).toMatchObject({ from: "climbOS <n@climbos.app>", to: ["ann@acme.test"] });
  });

  it("logs a failed send and carries on", async () => {
    const { db: d } = db([row(), row({ id: "n2" })]);
    const fetch = vi.fn().mockResolvedValueOnce(new Response("no", { status: 500 })).mockResolvedValueOnce(new Response("{}", { status: 200 }));
    await makeDeliverNotificationEmails({ db: d, apiKey: "k", from: "f@x.test", appUrl: "https://climbos.app", fetch })(null, ctx);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledWith("notification email failed", { status: 500, kind: "approval.requested" });
  });
});
