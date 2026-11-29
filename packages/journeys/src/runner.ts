// The journey send runner: claim due enrollments, check eligibility, render,
// check the send guard, write the receipt, send, then schedule the next step.
//
// It is a plain function with its storage and sender injected, so it can run
// in the worker, a cron route or a test. Nothing is sent unless a live sender
// is passed. The default is a dry run, which never uses up a step: each due
// step waits (deferred an hour at a time) until sending is switched on.
//
// attempts counts real failures only (a send the provider refused or that
// threw); it goes back to 0 whenever a step goes out or simply waits. A
// storage error defers the enrollment without counting.
import {
  eligibility,
  idempotencyKey,
  render,
  resendSender,
  schedule,
  sendGuard,
  unsubscribeHeaders,
  unsubscribeToken,
  type Contact,
  type Journey,
  type Sender,
} from "@climbos/messaging";

export type RunnerJourney = Journey & {
  workspaceId: string;
  status: "draft" | "active" | "paused";
  channel: "email" | "sms" | "whatsapp";
  business: string;
  fromName: string | null;
  replyTo: string | null;
  postalAddress: string | null;
  linkUrl: string | null;
  /** The workspace's own verified sending address; null or missing uses deps.fromEmail. */
  fromEmail?: string | null;
};

export type ClaimedEnrollment = {
  id: string;
  workspaceId: string;
  journeyId: string;
  contactId: string;
  startedAt: string;
  /** Failed sends in a row. */
  attempts: number;
};

export type ReceiptStatus = "queued" | "sent" | "failed" | "bounced" | "complained" | "skipped";

export type ReceiptRow = {
  id: string;
  stepId: string | null;
  status: ReceiptStatus;
  sentAt: string | null;
  createdAt: string;
  opened: boolean;
};

export type NewReceipt = {
  workspaceId: string;
  journeyId: string;
  enrollmentId: string;
  contactId: string;
  stepId: string;
  channel: "email" | "sms" | "whatsapp";
  toAddress: string;
  subject: string | null;
  idempotencyKey: string;
  status: "queued" | "skipped" | "failed";
  reason: string | null;
};

export interface RunnerStore {
  claimDue(limit: number): Promise<ClaimedEnrollment[]>;
  loadJourney(journeyId: string): Promise<RunnerJourney | null>;
  loadContact(contactId: string): Promise<{ contact: Contact; suppressed: boolean } | null>;
  receipts(enrollmentId: string): Promise<ReceiptRow[]>;
  /** Messages sent, bounced and complained about in this workspace in the last `windowHours`. */
  stats(workspaceId: string, windowHours: number): Promise<{ sent: number; bounced: number; complaints: number }>;
  /** Inserts the receipt, or returns the existing one with the same idempotency key. */
  insertReceipt(r: NewReceipt): Promise<{ id: string; status: ReceiptStatus; created: boolean }>;
  updateReceipt(
    id: string,
    patch: { status: ReceiptStatus; reason?: string | null; provider?: string; providerMessageId?: string; sentAt?: string },
  ): Promise<void>;
  /** Updates the enrollment and releases its lease. */
  updateEnrollment(
    id: string,
    patch: { state?: "active" | "completed" | "stopped" | "failed"; stateReason?: string | null; nextSendAt: string | null; attempts?: number },
  ): Promise<void>;
  pauseJourney(id: string, reason: string): Promise<void>;
}

export type RunnerSender =
  | { mode: "dry_run" }
  | { mode: "live"; provider: string; email: Sender["email"] };

export const DRY_RUN_REASON = "sending not enabled";
/** Why a step waits while journeys are a dry run. */
export const DRY_RUN_WAIT = "Sending isn't switched on yet, so this step is waiting. Nothing was sent.";

/** Live Resend sending only when RESEND_API_KEY and a from address are set; otherwise a dry run. */
export function defaultSender(env: Record<string, string | undefined> = process.env): RunnerSender {
  const key = env.RESEND_API_KEY?.trim();
  if (!key || !env.JOURNEYS_FROM_EMAIL?.trim()) return { mode: "dry_run" };
  return { mode: "live", provider: "resend", email: resendSender({ apiKey: key }).email };
}

export type RunnerDeps = {
  store: RunnerStore;
  sender: RunnerSender;
  unsubscribeSecret: string;
  /** Public origin for unsubscribe links, like https://climbos.app */
  appUrl: string;
  /** Sending address on the shared domain, like journeys@send.climbos.app */
  fromEmail: string;
  now?: () => Date;
  limit?: number;
  limits?: { maxPerDay?: number; maxBounceRate?: number; maxComplaintRate?: number };
  /** Failed sends in a row before an enrollment is marked failed. */
  maxAttempts?: number;
  /** True when the host is shutting down: no further enrollment is started (their leases run out and a later run takes them). */
  shouldStop?: () => boolean;
};

export type RunSummary = {
  claimed: number;
  sent: number;
  skipped: number;
  failed: number;
  stopped: number;
  completed: number;
  deferred: number;
  paused: string[];
};

const HOUR = 3_600_000;
const PROGRESSED: ReadonlySet<ReceiptStatus> = new Set(["sent", "skipped", "bounced", "complained"]);

export async function runJourneys(deps: RunnerDeps): Promise<RunSummary> {
  const now = deps.now ?? (() => new Date());
  const summary: RunSummary = { claimed: 0, sent: 0, skipped: 0, failed: 0, stopped: 0, completed: 0, deferred: 0, paused: [] };
  const claimed = await deps.store.claimDue(deps.limit ?? 50);
  summary.claimed = claimed.length;
  const journeys = new Map<string, RunnerJourney | null>();

  for (const enrollment of claimed) {
    if (deps.shouldStop?.()) break;
    try {
      if (!journeys.has(enrollment.journeyId)) journeys.set(enrollment.journeyId, await deps.store.loadJourney(enrollment.journeyId));
      const journey = journeys.get(enrollment.journeyId) ?? null;
      await runOne(deps, now, enrollment, journey, summary);
      // A pause during this run applies to the rest of the batch.
      if (journey && summary.paused.includes(journey.id)) journey.status = "paused";
    } catch (err) {
      // Storage or runner trouble, not the contact's: wait and try again, without counting an attempt.
      summary.failed++;
      await deps.store
        .updateEnrollment(enrollment.id, {
          nextSendAt: new Date(now().getTime() + HOUR / 4).toISOString(),
          stateReason: `Runner error: ${message(err)}`,
        })
        .catch(() => undefined);
    }
  }
  return summary;
}

async function runOne(
  deps: RunnerDeps,
  now: () => Date,
  e: ClaimedEnrollment,
  journey: RunnerJourney | null,
  summary: RunSummary,
): Promise<void> {
  const { store } = deps;
  if (!journey || journey.status !== "active") {
    // Leave it for when the journey is on again.
    await store.updateEnrollment(e.id, { nextSendAt: new Date(now().getTime() + HOUR).toISOString() });
    summary.deferred++;
    return;
  }
  if (e.attempts >= (deps.maxAttempts ?? 5)) {
    await store.updateEnrollment(e.id, { state: "failed", stateReason: "Too many failed attempts.", nextSendAt: null });
    summary.stopped++;
    return;
  }

  const receipts = await store.receipts(e.id);
  const progress = progressOf(receipts);
  const startedAt = new Date(e.startedAt);
  const plan = schedule(journey, startedAt, progress, {}, now());
  if (plan.done) {
    await store.updateEnrollment(e.id, { state: "completed", stateReason: null, nextSendAt: null });
    summary.completed++;
    return;
  }
  if (!plan.due) {
    await store.updateEnrollment(e.id, { nextSendAt: plan.at?.toISOString() ?? null, attempts: 0 });
    summary.deferred++;
    return;
  }
  const step = plan.due;

  const found = await store.loadContact(e.contactId);
  if (!found) {
    await store.updateEnrollment(e.id, { state: "stopped", stateReason: "The contact was deleted.", nextSendAt: null });
    summary.stopped++;
    return;
  }
  const { contact, suppressed } = found;
  const key = idempotencyKey({ workspaceId: e.workspaceId, journeyId: journey.id, contactId: contact.id, stepId: step.id });
  const to = (journey.channel === "email" ? contact.email : contact.phone)?.trim() || "(none)";
  const base = {
    workspaceId: e.workspaceId,
    journeyId: journey.id,
    enrollmentId: e.id,
    contactId: contact.id,
    stepId: step.id,
    channel: journey.channel,
    toAddress: to,
    idempotencyKey: key,
  };

  // 1. Eligibility, checked again at send time. Only the shared climbOS
  // domain has the stricter rules; the workspace's own verified domain doesn't.
  const ok = eligibility(contact, journey.channel, { suppressed, sharedDomain: !journey.fromEmail?.trim() });
  if (!ok.ok) {
    await store.insertReceipt({ ...base, subject: null, status: "skipped", reason: ok.reason });
    await store.updateEnrollment(e.id, { state: "stopped", stateReason: ok.reason, nextSendAt: null });
    summary.skipped++;
    summary.stopped++;
    return;
  }

  // 2. Send guard: pause on high bounce or complaint rates; wait when the daily cap is used.
  const stats = await store.stats(e.workspaceId, 24);
  const rates = sendGuard({ ...stats, windowHours: 24 }, { ...deps.limits, maxPerDay: Number.POSITIVE_INFINITY });
  if (!rates.ok) {
    await store.pauseJourney(journey.id, rates.reason);
    await store.updateEnrollment(e.id, { nextSendAt: now().toISOString() });
    if (!summary.paused.includes(journey.id)) summary.paused.push(journey.id);
    return;
  }
  const cap = sendGuard({ ...stats, windowHours: 24 }, deps.limits);
  if (!cap.ok) {
    await store.updateEnrollment(e.id, { nextSendAt: new Date(now().getTime() + HOUR).toISOString(), stateReason: cap.reason, attempts: 0 });
    summary.deferred++;
    return;
  }

  // 3. Channel: only email is wired up so far.
  if (journey.channel !== "email") {
    const reason = `${journey.channel === "sms" ? "Text message" : "WhatsApp"} sending isn't turned on yet.`;
    await store.insertReceipt({ ...base, subject: null, status: "skipped", reason });
    summary.skipped++;
    await reschedule(deps, now, e, journey, receipts, step.id, "skipped", summary);
    return;
  }

  // Dry run: the step waits until sending is on; nothing is written or used up.
  if (deps.sender.mode === "dry_run") {
    await store.updateEnrollment(e.id, { nextSendAt: new Date(now().getTime() + HOUR).toISOString(), stateReason: DRY_RUN_WAIT, attempts: 0 });
    summary.deferred++;
    return;
  }

  // 4. Render with the legal footer and a signed unsubscribe link.
  const unsubscribeUrl = `${deps.appUrl.replace(/\/+$/, "")}/u/${unsubscribeToken(deps.unsubscribeSecret, e.workspaceId, contact.id)}`;
  let message_: { subject?: string; text: string; html?: string };
  try {
    message_ = render(step, {
      firstName: contact.firstName ?? "",
      business: journey.business,
      address: journey.postalAddress ?? "",
      unsubscribeUrl,
      ...(journey.linkUrl ? { link: journey.linkUrl } : {}),
    });
  } catch (err) {
    const reason = message(err);
    await store.insertReceipt({ ...base, subject: step.subject ?? null, status: "failed", reason });
    await store.updateEnrollment(e.id, { state: "failed", stateReason: reason, nextSendAt: null });
    summary.failed++;
    summary.stopped++;
    return;
  }

  // 5. The receipt is written before the provider call.
  const receipt = await store.insertReceipt({ ...base, subject: message_.subject ?? null, status: "queued", reason: null });
  if (!receipt.created && receipt.status !== "queued" && receipt.status !== "failed") {
    // Already handled by an earlier run: just move on.
    await reschedule(deps, now, e, journey, receipts, step.id, receipt.status, summary);
    return;
  }

  // 6. Send.
  try {
    const address = journey.fromEmail?.trim() || deps.fromEmail;
    const from = journey.fromName ? `${journey.fromName.replace(/[<>"\r\n]/g, "")} <${address}>` : address;
    const res = await deps.sender.email({
      from,
      replyTo: journey.replyTo ?? undefined,
      to,
      subject: message_.subject ?? "",
      text: message_.text,
      html: message_.html,
      headers: unsubscribeHeaders(unsubscribeUrl),
      idempotencyKey: key,
    });
    await store.updateReceipt(receipt.id, {
      status: "sent",
      reason: null,
      provider: deps.sender.provider,
      providerMessageId: res.id,
      sentAt: now().toISOString(),
    });
    summary.sent++;
    await reschedule(deps, now, e, journey, receipts, step.id, "sent", summary);
  } catch (err) {
    await store.updateReceipt(receipt.id, { status: "failed", reason: message(err) });
    // A real failure: count it, and try again later with the same idempotency key.
    await store.updateEnrollment(e.id, { nextSendAt: new Date(now().getTime() + HOUR / 2).toISOString(), stateReason: message(err), attempts: e.attempts + 1 });
    summary.failed++;
  }
}

async function reschedule(
  deps: RunnerDeps,
  now: () => Date,
  e: ClaimedEnrollment,
  journey: RunnerJourney,
  receipts: ReceiptRow[],
  stepId: string,
  status: ReceiptStatus,
  summary: RunSummary,
): Promise<void> {
  const t = now().toISOString();
  const next = [
    ...receipts.filter((r) => r.stepId !== stepId),
    { id: "new", stepId, status, sentAt: t, createdAt: t, opened: false },
  ];
  const plan = schedule(journey, new Date(e.startedAt), progressOf(next), {}, now());
  if (plan.done) {
    await deps.store.updateEnrollment(e.id, { state: "completed", stateReason: null, nextSendAt: null, attempts: 0 });
    summary.completed++;
    return;
  }
  await deps.store.updateEnrollment(e.id, { stateReason: null, nextSendAt: (plan.at ?? now()).toISOString(), attempts: 0 });
}

function progressOf(receipts: ReceiptRow[]): { stepId: string; sentAt: string; opened?: boolean }[] {
  return receipts
    .filter((r) => r.stepId && PROGRESSED.has(r.status))
    .map((r) => ({ stepId: r.stepId as string, sentAt: r.sentAt ?? r.createdAt, opened: r.opened }));
}

function message(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  return m.slice(0, 300);
}
