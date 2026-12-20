import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { Cloud } from "../src/gateway.ts";
import { check, EmailWorker, fromReacher, servicesOf } from "../src/emails.ts";
import { fakeMail, reacherSays } from "./mail.ts";

let mail: Awaited<ReturnType<typeof fakeMail>>;
beforeAll(async () => { mail = await fakeMail(); });
afterAll(async () => { await mail.close(); });
beforeEach(() => { mail.seen.paid.length = 0; mail.seen.reacher.length = 0; mail.state.down = false; mail.state.paidError = ""; vi.spyOn(console, "error").mockImplementation(() => {}); });
const reacher = () => ({ url: mail.base, secret: "s" }), paid = () => ({ url: mail.base, key: "k", cost: 3900 });
const says = async (email: string, o: Parameters<typeof check>[0] = { reacher: reacher(), paid: paid() }) => { const { found, cost } = await check(o, email); return [found.verdict, found.reasons[0], cost]; };

test("Reacher's answers in our words", () => {
  const of = (n: string, domain = "acme.com") => { const f = fromReacher(reacherSays(`${n}@${domain}`) as never, domain); return [f.verdict, f.reasons[0]]; };
  expect(["ann", "gone", "off", "nomx", "full", "catchall", "blocked", "unsure"].map((n) => of(n))).toEqual([
    ["deliverable", "mailbox_exists"], ["undeliverable", "mailbox_not_found"], ["undeliverable", "mailbox_disabled"], ["undeliverable", "no_mail_server"], ["risky", "mailbox_full"], ["risky", "accepts_everything"], ["unknown", "unreachable"], ["unknown", "unclear"],
  ]);
  expect(of("unsure", "yahoo.com")).toEqual(["unknown", "hidden_by_provider"]);
});
test("the paid service is asked only about what Reacher couldn't settle", async () => {
  expect(await says("ann@acme.com")).toEqual(["deliverable", "mailbox_exists", 0]);
  expect(await says("gone@acme.com")).toEqual(["undeliverable", "mailbox_not_found", 0]);
  expect(await says("unsure@mailinator.com")).toEqual(["unknown", "unclear", 0]);
  expect(mail.seen.paid).toEqual([]);
  expect(mail.seen.reacher[0]!.secret).toBe("s");
  expect(await says("unsure-real@acme.com")).toEqual(["deliverable", "mailbox_exists", 3900]);
  expect(await says("catchall-fake@acme.com")).toEqual(["undeliverable", "mailbox_not_found", 3900]);
  expect(await says("blocked@acme.com")).toEqual(["unknown", "unreachable", 0]);
  expect(await says("unsure-real@acme.com", { reacher: reacher() })).toEqual(["unknown", "unclear", 0]);
  mail.state.paidError = "Insufficient credits";
  expect(await says("unsure-real@acme.com")).toEqual(["unknown", "unclear", 0]);
  await expect(says("ann@acme.com", { paid: paid() })).rejects.toThrow();
  mail.state.paidError = ""; mail.state.down = true;
  expect(await says("real@acme.com")).toEqual(["deliverable", "mailbox_exists", 3900]);
  await expect(says("ann@acme.com", { reacher: reacher() })).rejects.toThrow("503");
  expect([servicesOf({} as never), servicesOf({ REACHER_URL: "x" } as never)?.paid, servicesOf({ MILLIONVERIFIER_KEY: "k" } as never)?.paid?.cost]).toEqual([null, undefined, 3900]);
});
test("the worker: single checks don't wait, one domain isn't hurried, and an outage gives everything back", async () => {
  const left: unknown[] = [
    { lease: "L1", rows: [...Array.from({ length: 6 }, (_, n) => ({ id: `a${n}`, email: `p${n}@a.com`, single: false })), { id: "b", email: "gone@b.com", single: false }] },
    { lease: "L2", rows: [{ id: "s", email: "solo@other.com", single: true }] },
  ], saved: { lease: string; results: { id: string; verdict: string }[]; back: string[] }[] = [];
  const cloud = (async (fn: string, args: never) => { if (fn === "emails.claim") return left.shift() ?? null; saved.push(args); return null; }) as unknown as Cloud;
  const w = new EmailWorker({ cloud, services: { reacher: reacher() }, atOnce: 2, gap: 60, flush: 10, rest: 300 });
  await w.look(); await w.look();
  await vi.waitFor(() => expect(saved.flatMap((s) => s.results)).toHaveLength(8), { timeout: 5000 });
  const at = mail.seen.reacher.filter((r) => r.email.endsWith("@a.com")).map((r) => r.at);
  for (let n = 1; n < at.length; n++) expect(at[n]! - at[n - 1]!).toBeGreaterThanOrEqual(45);
  expect(mail.seen.reacher.findIndex((r) => r.email.startsWith("solo"))).toBeLessThan(4);
  expect(new Set(saved.map((s) => s.lease))).toEqual(new Set(["L1", "L2"]));

  saved.length = 0; mail.state.down = true;
  left.push({ lease: "L3", rows: Array.from({ length: 4 }, (_, n) => ({ id: `c${n}`, email: `p${n}@c.com`, single: false })) });
  await w.look();
  await vi.waitFor(() => expect(saved.flatMap((s) => s.back)).toHaveLength(4));
  expect(saved.flatMap((s) => s.results)).toEqual([]);
  left.push({ lease: "L4", rows: [{ id: "d", email: "ann@d.com", single: false }] });
  await w.look();
  expect(left).toHaveLength(1); // resting
  await new Promise((go) => setTimeout(go, 320)); mail.state.down = false;
  await w.look(); await w.stop();
  expect(saved.at(-1)).toMatchObject({ lease: "L4", results: [{ id: "d", verdict: "deliverable" }] });
});
