import { describe, expect, it } from "vitest";
import { verifyUnsubscribeToken, type Contact } from "@climbos/messaging";
import {
  DRY_RUN_REASON,
  DRY_RUN_WAIT,
  defaultSender,
  runJourneys,
  type ClaimedEnrollment,
  type NewReceipt,
  type ReceiptStatus,
  type RunnerJourney,
  type RunnerSender,
  type RunnerStore,
} from "./runner";

const SECRET = "x".repeat(40);
const NOW = new Date("2026-12-01T12:00:00Z");
const HOUR = 3_600_000;

function journey(over: Partial<RunnerJourney> = {}): RunnerJourney {
  return {
    id: "j1",
    kind: "welcome",
    name: "Welcome",
    workspaceId: "w1",
    status: "active",
    channel: "email",
    business: "Acme",
    fromName: "Acme",
    replyTo: "hi@acme.test",
    postalAddress: "1 High St, Leeds",
    linkUrl: "https://acme.test/shop",
    steps: [
      { id: "s1", waitHours: 0, channel: "email", subject: "Welcome, {{firstName}}", body: "Hi {{firstName}}, see {{link}}" },
      { id: "s2", waitHours: 48, channel: "email", subject: "Still there?", body: "Hello again from {{business}}" },
    ],
    ...over,
  };
}

const contact = (over: Partial<Contact> = {}): Contact => ({
  id: "c1",
  email: "ana@example.com",
  phone: null,
  firstName: "Ana",
  consent: "opted_in",
  kind: "consumer",
  country: "GB",
  unsubscribed: false,
  ...over,
});

type Receipt = Omit<NewReceipt, "status"> & { id: string; status: ReceiptStatus; providerMessageId?: string; sentAt?: string };

function fakeStore(opts: {
  journey?: RunnerJourney;
  contact?: Contact;
  suppressed?: boolean;
  enrollments?: ClaimedEnrollment[];
  stats?: { sent: number; bounced: number; complaints: number };
  receipts?: Receipt[];
}) {
  const receipts: Receipt[] = opts.receipts ?? [];
  const enrollmentUpdates: { id: string; patch: Parameters<RunnerStore["updateEnrollment"]>[1] }[] = [];
  const paused: string[] = [];
  const j = opts.journey ?? journey();
  let n = 0;
  const store: RunnerStore = {
    claimDue: async () => opts.enrollments ?? [{ id: "e1", workspaceId: "w1", journeyId: "j1", contactId: "c1", startedAt: NOW.toISOString(), attempts: 1 }],
    loadJourney: async () => j,
    loadContact: async () => ({ contact: opts.contact ?? contact(), suppressed: opts.suppressed ?? false }),
    receipts: async (enrollmentId) =>
      receipts
        .filter((r) => r.enrollmentId === enrollmentId)
        .map((r) => ({ id: r.id, stepId: r.stepId, status: r.status, sentAt: r.sentAt ?? null, createdAt: NOW.toISOString(), opened: false })),
    stats: async () => opts.stats ?? { sent: 0, bounced: 0, complaints: 0 },
    insertReceipt: async (r) => {
      const existing = receipts.find((x) => x.idempotencyKey === r.idempotencyKey);
      if (existing) return { id: existing.id, status: existing.status, created: false };
      const row = { ...r, id: `r${++n}` };
      receipts.push(row);
      return { id: row.id, status: row.status, created: true };
    },
    updateReceipt: async (id, patch) => {
      const r = receipts.find((x) => x.id === id)!;
      r.status = patch.status;
      r.reason = patch.reason ?? null;
      r.providerMessageId = patch.providerMessageId;
      r.sentAt = patch.sentAt;
    },
    updateEnrollment: async (id, patch) => {
      enrollmentUpdates.push({ id, patch });
    },
    pauseJourney: async (id) => {
      paused.push(id);
    },
  };
  return { store, receipts, enrollmentUpdates, paused };
}

function liveSender() {
  const sent: Parameters<Extract<RunnerSender, { mode: "live" }>["email"]>[0][] = [];
  const sender: RunnerSender = {
    mode: "live",
    provider: "fake",
    email: async (m) => {
      sent.push(m);
      return { id: `msg_${sent.length}` };
    },
  };
  return { sender, sent };
}

const deps = (store: RunnerStore, sender: RunnerSender) => ({
  store,
  sender,
  unsubscribeSecret: SECRET,
  appUrl: "https://climbos.test",
  fromEmail: "journeys@send.climbos.test",
  now: () => NOW,
});

describe("journey runner", () => {
  it("defaults to a dry run that never uses up a step: the step waits until sending is on", async () => {
    expect(defaultSender({})).toEqual({ mode: "dry_run" });
    expect(defaultSender({ RESEND_API_KEY: "re_x" }).mode).toBe("dry_run");
    expect(DRY_RUN_REASON).toBe("sending not enabled");
    const f = fakeStore({});
    const out = await runJourneys(deps(f.store, { mode: "dry_run" }));
    expect(out).toMatchObject({ claimed: 1, sent: 0, skipped: 0, deferred: 1 });
    expect(f.receipts).toHaveLength(0);
    expect(f.enrollmentUpdates.at(-1)?.patch).toMatchObject({ nextSendAt: new Date(NOW.getTime() + HOUR).toISOString(), stateReason: DRY_RUN_WAIT, attempts: 0 });
    // Switching sending on later sends that same first step.
    const { sender, sent } = liveSender();
    await runJourneys(deps(f.store, sender));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toBe("Welcome, Ana");
  });

  it("writes the receipt before sending, with footer, one-click headers and a valid unsubscribe link", async () => {
    const f = fakeStore({});
    const { sender, sent } = liveSender();
    let receiptsAtSend = -1;
    const wrapped: RunnerSender = {
      mode: "live",
      provider: "fake",
      email: async (m) => {
        receiptsAtSend = f.receipts.length;
        return (sender as Extract<RunnerSender, { mode: "live" }>).email(m);
      },
    };
    const out = await runJourneys(deps(f.store, wrapped));
    expect(out.sent).toBe(1);
    expect(receiptsAtSend).toBe(1);
    expect(f.receipts[0]).toMatchObject({ status: "sent", providerMessageId: "msg_1" });
    const m = sent[0];
    expect(m.from).toBe("Acme <journeys@send.climbos.test>");
    expect(m.text).toContain("1 High St, Leeds");
    expect(m.text).toContain("https://acme.test/shop");
    expect(m.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const url = /<(.+)>/.exec(m.headers?.["List-Unsubscribe"] ?? "")?.[1] ?? "";
    expect(url.startsWith("https://climbos.test/u/")).toBe(true);
    expect(verifyUnsubscribeToken(SECRET, url.split("/u/")[1])).toEqual({ workspaceId: "w1", contactId: "c1" });
    expect(m.idempotencyKey).toMatch(/^[0-9a-f]{64}$/);
  });

  it("sends from the workspace's own verified domain when it has one", async () => {
    const f = fakeStore({ journey: journey({ fromEmail: "hello@acme.test" }) });
    const { sender, sent } = liveSender();
    await runJourneys(deps(f.store, sender));
    expect(sent[0]?.from).toBe("Acme <hello@acme.test>");
  });

  it("never sends twice for the same step", async () => {
    const f = fakeStore({});
    const { sender, sent } = liveSender();
    await runJourneys(deps(f.store, sender));
    // The next run is claimed again before step 2 is due: nothing new goes out.
    await runJourneys(deps(f.store, sender));
    expect(sent).toHaveLength(1);
    expect(f.receipts).toHaveLength(1);
  });

  it("stops ineligible contacts with the reason and sends nothing", async () => {
    for (const c of [{ contact: contact({ unsubscribed: true }) }, { suppressed: true }, { contact: contact({ consent: "none" }) }]) {
      const f = fakeStore(c);
      const { sender, sent } = liveSender();
      const out = await runJourneys(deps(f.store, sender));
      expect(sent).toHaveLength(0);
      expect(out.stopped).toBe(1);
      expect(f.receipts[0].status).toBe("skipped");
      expect(f.enrollmentUpdates.at(-1)?.patch).toMatchObject({ state: "stopped", nextSendAt: null });
    }
  });

  it("pauses the journey on high complaint rates and waits when the daily cap is used", async () => {
    const bad = fakeStore({ stats: { sent: 100, bounced: 0, complaints: 2 } });
    const { sender, sent } = liveSender();
    const out = await runJourneys(deps(bad.store, sender));
    expect(out.paused).toEqual(["j1"]);
    expect(bad.paused).toEqual(["j1"]);
    expect(sent).toHaveLength(0);
    expect(bad.receipts).toHaveLength(0);

    const capped = fakeStore({ stats: { sent: 50, bounced: 0, complaints: 0 } });
    const out2 = await runJourneys(deps(capped.store, sender));
    expect(out2.deferred).toBe(1);
    expect(capped.paused).toEqual([]);
    expect(capped.enrollmentUpdates.at(-1)?.patch.nextSendAt).toBe(new Date(NOW.getTime() + HOUR).toISOString());
  });

  it("records provider failures and retries later with the same key", async () => {
    const f = fakeStore({});
    let calls = 0;
    const keys: string[] = [];
    const flaky: RunnerSender = {
      mode: "live",
      provider: "fake",
      email: async (m) => {
        keys.push(m.idempotencyKey);
        if (++calls === 1) throw new Error("resend returned 500: boom");
        return { id: "msg_ok" };
      },
    };
    const first = await runJourneys(deps(f.store, flaky));
    expect(first.failed).toBe(1);
    expect(f.receipts[0]).toMatchObject({ status: "failed", reason: "resend returned 500: boom" });
    await runJourneys(deps(f.store, flaky));
    expect(f.receipts).toHaveLength(1);
    expect(f.receipts[0].status).toBe("sent");
    expect(keys[0]).toBe(keys[1]);
  });

  it("fails a step that can't be rendered instead of sending placeholders", async () => {
    const f = fakeStore({ journey: journey({ linkUrl: null }) });
    const { sender, sent } = liveSender();
    await runJourneys(deps(f.store, sender));
    expect(sent).toHaveLength(0);
    expect(f.receipts[0]).toMatchObject({ status: "failed" });
    expect(f.receipts[0].reason).toContain("{{link}}");
  });

  it("leaves enrollments of paused journeys alone and completes finished ones", async () => {
    const paused = fakeStore({ journey: journey({ status: "paused" }) });
    const out = await runJourneys(deps(paused.store, { mode: "dry_run" }));
    expect(out.deferred).toBe(1);
    expect(paused.receipts).toHaveLength(0);

    const done = fakeStore({
      journey: journey({ steps: [journey().steps[0]] }),
      receipts: [],
    });
    await runJourneys(deps(done.store, liveSender().sender));
    expect(done.enrollmentUpdates.at(-1)?.patch).toMatchObject({ state: "completed", nextSendAt: null });
  });

  it("keeps going when one enrollment throws", async () => {
    const f = fakeStore({
      enrollments: [
        { id: "e1", workspaceId: "w1", journeyId: "j1", contactId: "c1", startedAt: NOW.toISOString(), attempts: 1 },
        { id: "e2", workspaceId: "w1", journeyId: "j1", contactId: "c2", startedAt: NOW.toISOString(), attempts: 1 },
      ],
    });
    const original = f.store.loadContact;
    f.store.loadContact = async (id) => {
      if (id === "c1") throw new Error("db down");
      return original(id);
    };
    const out = await runJourneys(deps(f.store, { mode: "dry_run" }));
    expect(out).toMatchObject({ claimed: 2, failed: 1, deferred: 1 });
    // A storage error defers without counting an attempt.
    expect(f.enrollmentUpdates.find((u) => u.id === "e1")?.patch).toMatchObject({ nextSendAt: new Date(NOW.getTime() + HOUR / 4).toISOString() });
    expect(f.enrollmentUpdates.find((u) => u.id === "e1")?.patch.attempts).toBeUndefined();
  });

  it("counts only real failures: a failed send adds one, a sent step resets, and five in a row stop it", async () => {
    const failing: RunnerSender = { mode: "live", provider: "fake", email: async () => Promise.reject(new Error("resend returned 500: boom")) };
    const f = fakeStore({ enrollments: [{ id: "e1", workspaceId: "w1", journeyId: "j1", contactId: "c1", startedAt: NOW.toISOString(), attempts: 2 }] });
    await runJourneys(deps(f.store, failing));
    expect(f.enrollmentUpdates.at(-1)?.patch.attempts).toBe(3);

    const ok = fakeStore({ enrollments: [{ id: "e1", workspaceId: "w1", journeyId: "j1", contactId: "c1", startedAt: NOW.toISOString(), attempts: 3 }] });
    await runJourneys(deps(ok.store, liveSender().sender));
    expect(ok.enrollmentUpdates.at(-1)?.patch.attempts).toBe(0);

    // Waiting for the next step isn't a failure either: many claims in a row never stop it.
    const waiting = fakeStore({ enrollments: [{ id: "e1", workspaceId: "w1", journeyId: "j1", contactId: "c1", startedAt: NOW.toISOString(), attempts: 0 }] });
    for (let i = 0; i < 8; i++) await runJourneys(deps(waiting.store, liveSender().sender));
    expect(waiting.enrollmentUpdates.some((u) => u.patch.state === "failed")).toBe(false);

    const tooMany = fakeStore({ enrollments: [{ id: "e1", workspaceId: "w1", journeyId: "j1", contactId: "c1", startedAt: NOW.toISOString(), attempts: 5 }] });
    const { sender, sent } = liveSender();
    await runJourneys(deps(tooMany.store, sender));
    expect(sent).toHaveLength(0);
    expect(tooMany.enrollmentUpdates.at(-1)?.patch).toMatchObject({ state: "failed" });
  });

  it("applies the shared-domain rules only when sending from the shared domain", async () => {
    // A legitimate-interest business contact: not on the shared domain, fine from the workspace's own.
    const li = contact({ consent: "legitimate_interest", kind: "business" });
    const shared = fakeStore({ contact: li });
    const a = liveSender();
    await runJourneys(deps(shared.store, a.sender));
    expect(a.sent).toHaveLength(0);
    const own = fakeStore({ contact: li, journey: journey({ fromEmail: "hello@acme.test" }) });
    const b = liveSender();
    await runJourneys(deps(own.store, b.sender));
    expect(b.sent).toHaveLength(1);
  });
});
