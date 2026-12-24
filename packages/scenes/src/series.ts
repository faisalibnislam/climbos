// The emails of a sequence, one inbox a day. Every day is the inbox of a single email, under an address of its own (dayPath in the engine),
// so what is counted there is counted as in any email test. The first day keeps a single email's addresses.
import { dayPath, INBOX, readSeries, SERIES, type Device, type Subject } from "@climbos/engine";
import type { Email } from "@climbos/email";
import { inboxScene, othersOf, subjectOf, type Other } from "./inbox.ts";
import type { Scene, SceneFile } from "./index.ts";

/** Every day's pages in one scene, which opens on the first. The audit reads the first email. Throws "unread" without an email, so it never plays blank. */
export function seriesScene(subject: Subject, files: SceneFile[], device: Device, emails: Email[], day?: string, seen?: ReadonlySet<string>): Scene {
  const all = emails.slice(0, SERIES.most), { gaps, inbox } = readSeries(subject), seed = subject.fields.seed ?? subject.title;
  if (!all.length) throw new Error("unread");
  // An email without a subject mustn't show what the sequence is called: no reader would see that.
  const mail = { ...subject, title: "" }, sent = all.map((_, i) => gaps[i] ?? (gaps.at(-1) ?? 0) + 2 * (i - Math.max(0, gaps.length - 1)));
  const shown: { on: number; others: Other[] }[] = [], been = (path: string) => seen?.has(path) === true, read = new Set<string>();
  /** The day of the test, and for a later email so many days on. */
  const dayAt = (on: number) => day && new Date(Date.parse(`${day}T00:00:00Z`) + on * 86_400_000).toISOString().slice(0, 10);
  /** Whether an earlier email (from 1) was opened, on its own day or later, and whether it was thrown away. */
  const opened = (k: number) => been(dayPath(k) + INBOX.email) || all.some((_, i) => been(`${dayPath(i + 1)}/earlier/${k}`)), gone = (k: number) => been(dayPath(k) + INBOX.deleted) || been(dayPath(k) + INBOX.spam);
  const days = all.map((email, i) => {
    const n = i + 1, under = dayPath(n), own = n === 1 ? seed : `${seed}:day:${n}`, on = sent[i]!;
    // Nobody gets the same other email twice while there are more, and one that comes back is as old as it would be.
    const around = othersOf(own, inbox, subjectOf(email), shown.flatMap((d) => d.others.map((f) => ({ ...f, age: f.age + on - d.on }))), dayAt(on));
    shown.push({ on, others: around.others });
    around.others.forEach((f, k) => { if (been(`${under}${INBOX.other}${k + 1}`)) read.add(f.address); });
    return inboxScene(mail, files, device, email, inbox, {
      // The report reads an email's subject from here.
      day: dayAt(on), seen, read: new Set(read), under, seed: own, around, title: `Email ${n} of ${all.length}: ${email.subject.trim() || "(no subject)"}`,
      earlier: all.slice(0, i).map((e, k) => ({ email: e, days: sent[i]! - sent[k]!, href: `${under}/earlier/${k + 1}`, unread: seen !== undefined && !opened(k + 1), gone: gone(k + 1) })).filter((e) => !e.gone),
    });
  });
  const [first, ...rest] = days, out = new Map(first!.files);
  rest.forEach((day, i) => {
    out.set(`${dayPath(i + 2)}${INBOX.list}`, { name: "page.html", mime: "text/html", bytes: new TextEncoder().encode(day.html) });
    for (const [path, file] of day.files) out.set(path, file);
  });
  return { ...first!, files: out, after: (now) => seriesScene(subject, files, device, emails, day, now) };
}
