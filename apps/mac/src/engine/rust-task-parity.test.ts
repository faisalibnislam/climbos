import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkWebhookUrl, isPrivateAddress, signWebhook } from "../../../../packages/webhooks/src/index";
import { notificationEmail } from "../../../worker/src/tasks/notification-emails";
import { buildAlerts, cleanAlertRules, digestEmail, intentStreakStart, type AlertCandidates, type DigestItem } from "../../../../packages/leads/src/intel/alerts";
import { cleanBands } from "../../../../packages/leads/src/intel/bands";
import { cleanMonitor } from "../../../../packages/leads/src/intel/monitor";
import { fairOrder } from "../../../../packages/outreach/src/index";
import { verifyUnsubscribeToken } from "../../../../packages/messaging/src/tokens";
import { cleanPageRules, cleanSiteBands, countSessions, foldEvents, normalisePath, pageKindOf, parseRelayEvent, siteSignalsForVisitor, type RelayEvent, type VisitorAction, type VisitorDayView } from "../../../../packages/leads/src/site/index";
import { companyDomainFromEmail } from "../../../../packages/leads/src/website-fallback";
import { eligibility, idempotencyKey, render, schedule, sendGuard, unsubscribeHeaders, unsubscribeToken, type Contact, type Journey, type Step } from "../../../../packages/messaging/src/index";

// Parity between the window's TypeScript tasks and their Rust ports (apps/mac/src-tauri/src/tasks): each fixture
// file holds inputs and the TypeScript's answers; the Rust tests (cargo test --lib tasks::) check that Rust gives the
// same answers for the same inputs. When TypeScript's behaviour changes on purpose, rewrite the answers with
// CLIMBOS_WRITE_PARITY=1 pnpm vitest run apps/mac/src/engine/rust-task-parity.test.ts, then make the Rust port match.

const DIR = join(__dirname, "../../src-tauri/src/tasks/fixtures");
const WRITE = process.env.CLIMBOS_WRITE_PARITY === "1";

type Case = { in: unknown; out: unknown };

/** The answer, or the error's message (the Rust ports return the same message). */
const orError = (fn: () => unknown) => {
  try {
    return fn();
  } catch (e) {
    return { error: (e as Error).message };
  }
};

const FUNCTIONS: Record<string, Record<string, (input: never) => unknown>> = {
  "messaging.json": {
    eligibility: (i: { contact: Contact; channel: "email" | "sms" | "whatsapp"; suppressed: boolean; sharedDomain?: boolean }) =>
      eligibility(i.contact, i.channel, { suppressed: i.suppressed, ...(i.sharedDomain === undefined ? {} : { sharedDomain: i.sharedDomain }) }),
    sendGuard: (i: { sent: number; bounced: number; complaints: number; windowHours: number; limits: Record<string, number> }) => sendGuard(i, i.limits),
    render: (i: { step: Step; vars: Record<string, string> }) => orError(() => render(i.step, i.vars)),
    idempotencyKey: ([workspaceId, journeyId, contactId, stepId]: string[]) => idempotencyKey({ workspaceId: workspaceId!, journeyId: journeyId!, contactId: contactId!, stepId: stepId! }),
    unsubscribeToken: ([secret, ws, contact]: string[]) => orError(() => unsubscribeToken(secret!, ws!, contact!)),
    unsubscribeHeaders: (url: string) => orError(() => unsubscribeHeaders(url)),
    // Rust checks these on a database (its local time comes from Postgres): journeys.rs schedule_parity.
    schedule: (i: { journey: Journey; startedAt: string; progress: { stepId: string; sentAt: string; opened?: boolean }[]; purchased: boolean; now: string }) => {
      const p = schedule(i.journey, new Date(i.startedAt), i.progress, { purchased: i.purchased }, new Date(i.now));
      return { due: p.due?.id ?? null, at: p.at?.toISOString() ?? null, done: p.done };
    },
  },
  "webhooks.json": {
    isPrivateAddress: (ip: string) => isPrivateAddress(ip),
    checkWebhookUrl: (url: string) => checkWebhookUrl(url),
    signWebhook: ([secret, id, ts, body]: [string, string, string, string]) => {
      try {
        return signWebhook(secret, id, ts, body);
      } catch {
        return null;
      }
    },
    // The Rust port sends jsonb's text without its spaces; that must be what JSON.stringify(JSON.parse(text)) gives.
    compact: (text: string) => JSON.stringify(JSON.parse(text)),
  },
  "alert-digest.json": {
    digestEmail: (i: { items: DigestItem[]; name: string | null; appUrl: string }) => digestEmail(i.items, { name: i.name, appUrl: i.appUrl }),
  },
  "intel-alerts.json": {
    cleanAlertRules: (raw: unknown) => cleanAlertRules(raw),
    highFloor: (raw: unknown) => cleanBands(raw).high,
    intentStreakStart: (i: { history: { day: string; intent: number | null }[]; today: string; current: number; highFloor: number }) =>
      intentStreakStart(i.history, i.today, i.current, i.highFloor),
    buildAlerts: (i: { rules: unknown; monitor: unknown; keywords: string[]; watchOff: string[]; candidates: Omit<AlertCandidates, "recentJumps"> & { recentJumps: string[] } }) =>
      buildAlerts({ ...i.candidates, recentJumps: new Set(i.candidates.recentJumps) }, { rules: cleanAlertRules(i.rules), monitor: cleanMonitor(i.monitor), keywords: i.keywords, watchOff: new Set(i.watchOff) }),
  },
  "unsubscribes.json": {
    verifyUnsubscribeToken: ([secret, token]: [string, string]) => verifyUnsubscribeToken(secret, token),
  },
  "outreach.json": {
    fairOrder: (i: { due: { mailboxId: string; workspaceId: string; dueAt: number }[]; limit: number }) => fairOrder(i.due, i.limit).map((d) => d.mailboxId),
  },
  "site.json": {
    normalisePath: (p: string) => normalisePath(p),
    pageKindOf: (i: { path: string; rules: unknown }) => pageKindOf(i.path, cleanPageRules(i.rules)),
    cleanPageRules: (raw: unknown) => cleanPageRules(raw),
    parseRelayEvent: (raw: unknown) => parseRelayEvent(raw),
    foldEvents: (i: { events: unknown[]; rules: unknown }) =>
      foldEvents(
        i.events.map(parseRelayEvent).filter((e): e is RelayEvent => e !== null),
        cleanPageRules(i.rules),
      ),
    countSessions: (i: { times: number[]; lastSeen: number | null }) => countSessions(i.times, i.lastSeen),
    cleanSiteBands: (raw: unknown) => cleanSiteBands(raw),
    siteSignalsForVisitor: (i: { views: VisitorDayView[]; actions: VisitorAction[]; bands: unknown; only: string[] | null }) =>
      siteSignalsForVisitor(i.views, i.actions, { bands: cleanSiteBands(i.bands), ...(i.only ? { only: new Set(i.only) } : {}) }),
    companyDomainFromEmail: (e: string) => companyDomainFromEmail(e),
    localeCompare: ([a, b]: [string, string]) => Math.sign(a.localeCompare(b)),
  },
  "notification-emails.json": {
    notificationEmail: (i: { title: string; body: string | null; link: string | null; name: string | null; appUrl: string }) =>
      notificationEmail({ id: "x", user_id: "u", kind: "k", email: "a@b.test", title: i.title, body: i.body, link: i.link, name: i.name }, i.appUrl),
  },
};

describe("Rust task parity fixtures", () => {
  it("every fixture file has its TypeScript functions", () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith(".json"));
    expect(files.sort()).toEqual(Object.keys(FUNCTIONS).sort());
  });

  for (const [file, fns] of Object.entries(FUNCTIONS)) {
    it(`${file}: TypeScript gives the recorded answers`, () => {
      const path = join(DIR, file);
      const fixture = JSON.parse(readFileSync(path, "utf8")) as Record<string, Case[]>;
      expect(Object.keys(fixture).sort()).toEqual(Object.keys(fns).sort());
      for (const [name, cases] of Object.entries(fixture)) {
        for (const c of cases) {
          const got = fns[name]!(c.in as never) ?? null;
          if (WRITE) c.out = got;
          else expect(got, `${name}(${JSON.stringify(c.in)})`).toEqual(c.out);
        }
      }
      if (WRITE) writeFileSync(path, `${JSON.stringify(fixture, null, 1)}\n`);
    });
  }
});
