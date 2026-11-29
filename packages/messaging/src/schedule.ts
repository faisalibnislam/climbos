import type { Journey, Step } from "./types";

const HOUR = 3_600_000;

/**
 * Works out the next step of a journey for one contact.
 *
 * - Each step's `waitHours` counts from the previous step: from its actual send
 *   time if it was sent, otherwise from when it was scheduled (a skipped step's
 *   wait still counts). The first step counts from `startedAt`.
 * - `not_purchased` steps are skipped once the contact has bought.
 * - `not_opened` steps are skipped if the last sent message was opened (and
 *   when nothing has been sent yet there is nothing to have opened, so it runs).
 * - Inside quiet hours the send moves to the end of the quiet window.
 *
 * Returns `due` when the step should go now, otherwise `at` is when to check
 * again. `done` is true when nothing is left to send.
 */
export function schedule(
  journey: Journey,
  startedAt: Date,
  progress: { stepId: string; sentAt: string; opened?: boolean }[],
  events: { purchased?: boolean },
  now: Date,
): { due: Step | null; at: Date | null; done: boolean } {
  const sent = new Map(progress.map((p) => [p.stepId, p]));
  let anchor = startedAt.getTime();
  let lastOpened: boolean | null = null;

  for (const step of journey.steps) {
    const record = sent.get(step.id);
    if (record) {
      const t = Date.parse(record.sentAt);
      if (Number.isNaN(t)) throw new Error(`Invalid sentAt for step "${step.id}".`);
      anchor = t;
      lastOpened = record.opened === true;
      continue;
    }

    const wait = Math.max(0, step.waitHours) * HOUR;
    const scheduled = anchor + wait;

    if (skip(step, events, lastOpened)) {
      anchor = scheduled;
      continue;
    }

    let at = scheduled;
    if (journey.quietHours) at = afterQuietHours(new Date(at), journey.quietHours).getTime();

    if (at <= now.getTime()) {
      if (journey.quietHours && inQuietHours(now, journey.quietHours)) {
        return { due: null, at: afterQuietHours(now, journey.quietHours), done: false };
      }
      return { due: step, at: new Date(at), done: false };
    }
    return { due: null, at: new Date(at), done: false };
  }

  return { due: null, at: null, done: true };
}

function skip(step: Step, events: { purchased?: boolean }, lastOpened: boolean | null): boolean {
  switch (step.condition ?? "always") {
    case "not_purchased":
      return events.purchased === true;
    case "not_opened":
      return lastOpened === true;
    case "always":
      return false;
  }
}

type Quiet = { start: number; end: number; tz: string };

function localTime(d: Date, tz: string): { hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { hour: get("hour") % 24, minute: get("minute"), second: get("second") };
}

export function inQuietHours(d: Date, q: Quiet): boolean {
  if (q.start === q.end) return false;
  const { hour } = localTime(d, q.tz);
  return q.start < q.end ? hour >= q.start && hour < q.end : hour >= q.start || hour < q.end;
}

/** The first moment at or after `d` that is outside quiet hours (the top of a local hour). */
export function afterQuietHours(d: Date, q: Quiet): Date {
  let t = d.getTime();
  for (let i = 0; i < 48 && inQuietHours(new Date(t), q); i++) {
    const { minute, second } = localTime(new Date(t), q.tz);
    const ms = new Date(t).getUTCMilliseconds();
    t += (60 - minute) * 60_000 - second * 1000 - ms;
  }
  return new Date(t);
}
