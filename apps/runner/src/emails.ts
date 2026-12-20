// Checks email addresses: our own Reacher server asks the mail server first, then a paid service looks at what Reacher couldn't settle.
// Reacher: https://docs.reacher.email. MillionVerifier: https://developer.millionverifier.com.
import { CloudError } from "@climbos/cloud/client";
import { hidesMailboxes, isDisposable, parse, type Found, type Reason } from "@climbos/email";
import type { Cloud } from "./gateway.ts";

type Claimed = NonNullable<Awaited<ReturnType<typeof claim>>>;
const claim = (c: Cloud, most: number) => c("emails.claim", { most });
type Row = Claimed["rows"][number];
/** No service could be reached, so nothing is known about any address. */
export class Down extends Error {}

type Problem = { type?: string };
type Reply = {
  is_reachable?: "safe" | "risky" | "invalid" | "unknown"; misc?: { is_disposable?: boolean } & Problem; mx?: { accepts_mail?: boolean; records?: string[] } & Problem;
  smtp?: { can_connect_smtp?: boolean; has_full_inbox?: boolean; is_catch_all?: boolean; is_deliverable?: boolean; is_disabled?: boolean } & Problem; syntax?: { is_valid_syntax?: boolean };
};
/** Reacher's answer in our words. Each part can be an error object instead of its details. */
export function fromReacher(r: Reply, domain: string): Found {
  const mx = (r.mx?.records ?? []).map((h) => h.trim().toLowerCase().replace(/\.$/, "")).filter(Boolean), s = r.smtp ?? {}, all = { mx, acceptsAll: s.is_catch_all ?? null, disposable: r.misc?.is_disposable === true };
  const is = (verdict: Found["verdict"], ...reasons: (Reason | false | undefined)[]): Found => ({ ...all, verdict, reasons: reasons.filter((x) => typeof x === "string") });
  if (r.is_reachable === "safe") return is("deliverable", "mailbox_exists");
  if (r.is_reachable === "invalid") return is("undeliverable", r.syntax?.is_valid_syntax === false ? "invalid_syntax" : r.mx?.accepts_mail === false ? (mx.length ? "refuses_mail" : "no_mail_server") : s.is_disabled ? "mailbox_disabled" : "mailbox_not_found");
  if (r.is_reachable === "risky") return is("risky", s.has_full_inbox && "mailbox_full", s.is_catch_all && "accepts_everything");
  return is("unknown", s.can_connect_smtp === false ? "unreachable" : hidesMailboxes(domain, mx) ? "hidden_by_provider" : "unclear");
}

export type Services = {
  reacher?: { url: string; secret?: string };
  /** MillionVerifier's key, and what a check costs us in micro-dollars. */
  paid?: { url: string; key: string; cost: number };
  timeout?: number;
};
async function askReacher(o: NonNullable<Services["reacher"]>, email: string, domain: string, timeout: number): Promise<Found> {
  const ask = (path: string) => fetch(`${o.url.replace(/\/$/, "")}${path}`, {
    method: "POST", headers: { "content-type": "application/json", ...(o.secret ? { "x-reacher-secret": o.secret } : {}) }, body: JSON.stringify({ to_email: email }), signal: AbortSignal.timeout(timeout),
  });
  let r: Response;
  try {
    r = await ask("/v1/check_email");
    if (r.status === 404) r = await ask("/v0/check_email");
  } catch (e) {
    // One mail server that never answers isn't a broken checker.
    if (e instanceof DOMException && e.name === "TimeoutError") return { verdict: "unknown", reasons: ["unreachable"], acceptsAll: null, mx: [] };
    throw new Down("Reacher can’t be reached");
  }
  if (!r.ok) throw new Down(`Reacher answered ${r.status}`);
  const reply = (await r.json().catch(() => null)) as Reply | null;
  if (!reply?.is_reachable) throw new Down("Reacher’s answer can’t be read");
  return fromReacher(reply, domain);
}
/** Null when the service gave no answer. Its errors are about our account, such as no credits left. */
async function askPaid(o: NonNullable<Services["paid"]>, email: string): Promise<{ found: Found | null; cost: number } | null> {
  // The key can only go in the address, so the address must never be logged.
  const r = await fetch(`${o.url.replace(/\/$/, "")}/api/v3/?${new URLSearchParams({ api: o.key, email, timeout: "20" })}`, { signal: AbortSignal.timeout(40_000) }).catch(() => null);
  const b = (await r?.json().catch(() => null)) as { result?: string; error?: string } | null;
  if (!r?.ok || !b || b.error || !b.result || b.result === "error") { if (b?.error) console.error("MillionVerifier:", String(b.error).slice(0, 100)); return null; }
  const is = (verdict: Found["verdict"], reason: Reason): Found => ({ verdict, reasons: [reason], acceptsAll: reason === "accepts_everything" ? true : null, mx: [], disposable: reason === "disposable" });
  const found = ({ ok: is("deliverable", "mailbox_exists"), invalid: is("undeliverable", "mailbox_not_found"), catch_all: is("risky", "accepts_everything"), disposable: is("risky", "disposable") } as Record<string, Found>)[b.result] ?? null;
  return { found, cost: found ? o.cost : 0 };
}

export async function check(o: Services, email: string): Promise<{ found: Found; cost: number }> {
  const { domain } = parse(email)!;
  let first: Found | null = null, trouble: unknown = null;
  if (o.reacher) try { first = await askReacher(o.reacher, email, domain, o.timeout ?? 60_000); } catch (e) { if (!(e instanceof Down)) throw e; trouble = e; }
  const settled = first && first.verdict !== "unknown" && first.reasons[0] !== "accepts_everything";
  if (first && (settled || !o.paid || first.disposable || isDisposable(domain))) return { found: first, cost: 0 };
  const second = o.paid ? await askPaid(o.paid, email) : null;
  if (second?.found) return { found: { ...second.found, mx: first?.mx ?? [], acceptsAll: second.found.acceptsAll ?? first?.acceptsAll ?? null }, cost: second.cost };
  if (first) return { found: first, cost: 0 };
  if (second) return { found: { verdict: "unknown", reasons: [hidesMailboxes(domain, []) ? "hidden_by_provider" : "unclear"], acceptsAll: null, mx: [] }, cost: 0 };
  throw trouble ?? new Down("No service answered");
}

type Job = Row & { lease: string; domain: string };
type Result = { id: Row["id"]; verdict: Found["verdict"]; reasons: Reason[]; acceptsAll: boolean | null; mx: string[]; disposable: boolean; cost: number };
export class EmailWorker {
  private queue: Job[] = [];
  private going = 0;
  private next = new Map<string, number>();
  private out = new Map<string, { results: Result[]; back: Row["id"][] }>();
  private timer?: NodeJS.Timeout;
  private saving: Promise<void> = Promise.resolve();
  private restUntil = 0;
  private stopping = false;
  constructor(private o: { cloud: Cloud; services: Services; atOnce: number; /** Milliseconds between two checks at one domain, so a mail server doesn't take us for an attack. */ gap: number; /** How long to wait when no service answers. */ rest?: number; flush?: number }) {}

  get busy() { return this.going + this.queue.length; }
  /** Takes addresses while there is room. Single checks come along even when a long list fills the queue. */
  async look() {
    if (this.stopping || Date.now() < this.restUntil) return;
    const c = await claim(this.o.cloud, Math.max(0, this.o.atOnce * 2 - this.busy));
    if (!c) return;
    const jobs = c.rows.map((r) => ({ ...r, lease: c.lease, domain: parse(r.email)!.domain }));
    this.queue = [...jobs.filter((j) => j.single), ...this.queue, ...jobs.filter((j) => !j.single)];
    this.pump();
  }
  private pump() {
    clearTimeout(this.timer);
    const now = Date.now();
    for (const [d, at] of this.next) if (at <= now) this.next.delete(d);
    for (let i = 0; i < this.queue.length;) {
      const j = this.queue[i]!, full = this.going >= this.o.atOnce + (j.single ? 3 : 0); // three places only single checks may use
      if (full || this.next.has(j.domain)) { i++; continue; }
      this.queue.splice(i, 1);
      this.next.set(j.domain, now + this.o.gap);
      this.going++;
      void this.one(j).finally(() => { this.going--; this.pump(); });
    }
    const soonest = Math.min(...this.queue.map((j) => this.next.get(j.domain) ?? Infinity));
    if (soonest < Infinity) this.timer = setTimeout(() => this.pump(), soonest - now + 1);
  }
  private async one(j: Job) {
    try {
      const { found, cost } = await check(this.o.services, j.email);
      this.add(j, { id: j.id, verdict: found.verdict, reasons: found.reasons, acceptsAll: found.acceptsAll, mx: found.mx, disposable: found.disposable ?? false, cost });
    } catch (e) {
      // Everything goes back, and nothing new is taken for a while. An outage mustn't turn a list into Unknown.
      console.error("email check", e instanceof Down ? e.message : "failed");
      this.restUntil = Date.now() + (this.o.rest ?? 30_000);
      for (const q of [j, ...this.queue.splice(0)]) this.add(q, null);
    }
  }
  private add(j: Job, result: Result | null) {
    if (!this.out.size) setTimeout(() => void this.flush(), this.o.flush ?? 700);
    const o = this.out.get(j.lease) ?? { results: [], back: [] };
    if (result) o.results.push(result); else o.back.push(j.id);
    this.out.set(j.lease, o);
  }
  private flush() {
    const all = [...this.out];
    this.out.clear();
    return (this.saving = this.saving.then(async () => {
      for (const [lease, o] of all) for (let n = 0; ; n++) {
        try { await this.o.cloud("emails.save", { lease, ...o }); break; }
        catch (e) {
          if (n === 5 || (e instanceof CloudError && !["offline", "server"].includes(e.code))) { console.error("email save", e instanceof Error ? e.message : e); break; }
          await new Promise((go) => setTimeout(go, 500 * 2 ** n));
        }
      }
    }));
  }
  /** Finishes what has started and gives the rest back. */
  async stop() {
    this.stopping = true;
    for (const q of this.queue.splice(0)) this.add(q, null);
    const until = Date.now() + 20_000;
    while (this.going && Date.now() < until) await new Promise((go) => setTimeout(go, 50));
    await this.flush();
  }
}

/** Null when neither service is set up. */
export function servicesOf(env: NodeJS.ProcessEnv): Services | null {
  const { REACHER_URL: url, REACHER_SECRET: secret, MILLIONVERIFIER_KEY: key } = env;
  if (!url && !key) return null;
  return { reacher: url ? { url, secret } : undefined, paid: key ? { url: env.MILLIONVERIFIER_URL ?? "https://api.millionverifier.com", key, cost: Number(env.MILLIONVERIFIER_COST ?? 3900) } : undefined };
}
