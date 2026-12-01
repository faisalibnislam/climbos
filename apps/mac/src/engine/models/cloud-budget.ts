// Cloud AI spending limits through the team's budget ledger in the relay
// (docs/mac-architecture-plan.md stage 2b, "Cloud AI spending";
// docs/local-compute-plan.md "3. Budget ledger"), so every Mac in the team
// shares one limit and none can overspend with another.
//
// Each cloud AI call holds its estimated cost from up to three buckets: the
// team's monthly total ("ai_cloud", $10 until changed), the provider's own
// monthly limit ("ai_anthropic", "ai_openai", "ai_google", only once set) and
// the daily limit ("ai_day_<yyyymmdd>", only once set). The provider's
// reported usage settles each hold; a failed call releases them. Own-key runs
// count too: it is still the team's money. Without the relay (no team, or
// offline) nothing is held, so the cloud call is refused and the work stays
// local. At 80% and 100% of any limit, Owners and Admins are told once a month.

import { CloudLimitError, CLOUD_PROVIDERS, type CloudBudget, type CloudHold, type CloudProvider } from "../../../../../packages/plan/src/ai";
import { reserveBucket, type BucketAnswer, type RelayBudget } from "../compute/budget";

export type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

/** The limit settings (platform_settings, dollars a month unless daily). */
export const CLOUD_SPEND_SETTINGS = {
  total: "ai_cloud_monthly_cap_usd",
  daily: "ai_cloud_daily_cap_usd",
  anthropic: "ai_anthropic_monthly_cap_usd",
  openai: "ai_openai_monthly_cap_usd",
  google: "ai_google_monthly_cap_usd",
} as const;

export const DEFAULT_CLOUD_MONTHLY_USD = 10;

export type SpendLimits = { total: Cap; daily: Cap | null } & Partial<Record<CloudProvider, Cap>>;
type Cap = { cap: number; setAt: number };

export async function readSpendLimits(query: Query): Promise<SpendLimits> {
  const keys = Object.values(CLOUD_SPEND_SETTINGS);
  const rows = (
    await query(
      "select key, (value #>> '{}')::numeric::float8 as n, (extract(epoch from updated_at) * 1000)::float8 as at from public.platform_settings where key = any($1::text[]) and jsonb_typeof(value) = 'number'",
      [keys],
    )
  ).rows;
  const get = (k: string): Cap | null => {
    const r = rows.find((x) => x.key === k);
    const n = Number(r?.n);
    return r && Number.isFinite(n) && n >= 0 ? { cap: n, setAt: Number(r.at ?? 0) } : null;
  };
  // A daily or provider limit of 0 means none of its own (Admin › Data sources says so); a total of 0 stops cloud AI.
  const optional = (k: string) => {
    const c = get(k);
    return c && c.cap > 0 ? c : null;
  };
  const out: SpendLimits = { total: get(CLOUD_SPEND_SETTINGS.total) ?? { cap: DEFAULT_CLOUD_MONTHLY_USD, setAt: 0 }, daily: optional(CLOUD_SPEND_SETTINGS.daily) };
  for (const p of ["anthropic", "openai", "google"] as const) {
    const c = optional(CLOUD_SPEND_SETTINGS[p]);
    if (c) out[p] = c;
  }
  return out;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const usd = (n: number) => `$${n < 100 ? n.toFixed(2).replace(/\.00$/, "") : Math.round(n)}`;
const label = (p: CloudProvider) => CLOUD_PROVIDERS.find((x) => x.provider === p)!.label;

export type SpendAlert = { bucket: string; level: 80 | 100; title: string; body: string };

/** The relay bucket names for one call to `provider` today, with their limits. */
export function bucketsFor(provider: CloudProvider, limits: SpendLimits, now = new Date()): { bucket: string; scope: "total" | "provider" | "daily"; cap: Cap }[] {
  const out: { bucket: string; scope: "total" | "provider" | "daily"; cap: Cap }[] = [{ bucket: "ai_cloud", scope: "total", cap: limits.total }];
  const own = limits[provider];
  if (own) out.push({ bucket: `ai_${provider}`, scope: "provider", cap: own });
  if (limits.daily) out.push({ bucket: `ai_day_${now.toISOString().slice(0, 10).replace(/-/g, "")}`, scope: "daily", cap: limits.daily });
  return out;
}

/** The owner's words for a refusal. */
export function limitMessage(scope: "total" | "provider" | "daily", provider: CloudProvider, a: Pick<BucketAnswer, "cap" | "spent" | "held">, now = new Date()): string {
  const used = usd(Math.min(a.cap, a.spent + a.held));
  if (scope === "total") return `Cloud AI limit reached for ${MONTHS[now.getUTCMonth()]}: ${used} of ${usd(a.cap)}. Raise it in Admin › Local AI models.`;
  if (scope === "daily") return `Today's cloud AI limit is reached: ${used} of ${usd(a.cap)}. Raise it in Admin › Local AI models.`;
  return `${label(provider)}'s limit for ${MONTHS[now.getUTCMonth()]} is reached (${used} of ${usd(a.cap)}), so the next provider is tried.`;
}

/** The alerts a bucket's new total crosses (80% and 100%), each once a month (`sent` holds what was sent). */
export function crossed(bucket: string, a: Pick<BucketAnswer, "cap" | "spent" | "month">, sent: Set<string>): SpendAlert[] {
  if (!(a.cap > 0)) return [];
  const share = a.spent / a.cap;
  const what = bucket === "ai_cloud" ? "the team's cloud AI limit" : bucket.startsWith("ai_day_") ? "today's cloud AI limit" : `${label(bucket.slice(3) as CloudProvider)}'s monthly limit`;
  const out: SpendAlert[] = [];
  for (const level of [80, 100] as const) {
    const key = `${a.month ?? ""}:${bucket.startsWith("ai_day_") ? bucket : bucket}:${level}`;
    if (share * 100 >= level && !sent.has(key)) {
      sent.add(key);
      out.push({
        bucket,
        level,
        title: level === 100 ? `Cloud AI: ${what} is used up` : `Cloud AI: ${level}% of ${what} used`,
        body: `${usd(a.spent)} of ${usd(a.cap)} spent. ${level === 100 ? "AI runs on this team's Macs only until it resets or is raised" : "Local models keep running"}; an Owner or Admin can change it in Admin › Local AI models.`,
      });
    }
  }
  return out;
}

type Hold = CloudHold & { parts: { token: string; bucket: string }[] };

/**
 * The CloudBudget the router uses on the Mac. `relay` is null without local compute (then every cloud call is
 * refused: no reservation, no call).
 */
export function relayCloudBudget(o: {
  relay: () => RelayBudget | null;
  query: Query;
  alert?: (a: SpendAlert) => Promise<void> | void;
  /** Alerts already sent (bucket:level per month), kept by the caller across restarts. */
  sent?: Set<string>;
  log?: (m: string) => void;
  now?: () => Date;
}): CloudBudget {
  const sent = o.sent ?? new Set<string>();
  const now = () => (o.now ? o.now() : new Date());
  const notify = async (bucket: string, a: BucketAnswer) => {
    for (const alert of crossed(bucket, a, sent)) await Promise.resolve(o.alert?.(alert)).catch(() => undefined);
  };
  const deliver = async (relay: RelayBudget, action: "budget_settle" | "budget_release", body: Record<string, unknown>) => {
    try {
      return await relay.call(action, body);
    } catch (e) {
      o.log?.(`cloud AI ${action.slice(7)} not delivered: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  };
  return {
    async reserve(provider, amount) {
      const relay = o.relay();
      if (!relay || !relay.deps.team()) throw new CloudLimitError("This Mac isn't in a team, so climbOS can't check the team's cloud AI limit. Nothing was sent to a cloud AI; local models still answer.", "no_budget");
      const limits = await readSpendLimits(o.query);
      const parts: { token: string; bucket: string }[] = [];
      const undo = async () => {
        for (const p of parts) await deliver(relay, "budget_release", { token: p.token });
      };
      for (const b of bucketsFor(provider, limits, now())) {
        let a: BucketAnswer;
        try {
          a = await reserveBucket(relay, b.bucket, Math.max(amount, 0.000001), b.cap);
        } catch {
          await undo();
          throw new CloudLimitError("climbOS couldn't reach the team's budget in the climbOS cloud, so it didn't call a cloud AI. Nothing was spent; local models still answer.", "no_budget");
        }
        if (!a.granted) {
          await undo();
          if (a.reason === "cap_reached") {
            await notify(b.bucket, { ...a, spent: Math.max(a.spent, a.cap) });
            throw new CloudLimitError(limitMessage(b.scope, provider, a, now()), b.scope);
          }
          throw new CloudLimitError("The team's cloud AI budget is busy with too many open calls; try again in a few minutes.", "no_budget");
        }
        parts.push({ token: a.token, bucket: b.bucket });
      }
      return { id: parts.map((p) => p.token).join(","), usd: amount, parts } as Hold;
    },
    async settle(hold, actual) {
      const relay = o.relay();
      if (!relay) return;
      for (const p of (hold as Hold).parts) {
        const out = (await deliver(relay, "budget_settle", { token: p.token, actual: Math.max(0, actual) })) as (BucketAnswer & { providers?: unknown }) | null;
        if (out && typeof out.cap === "number" && typeof out.spent === "number") await notify(p.bucket, { ...out, granted: true, token: p.token, reason: null, held: out.held ?? 0, remaining: out.remaining ?? 0, month: out.month ?? null });
      }
    },
    async release(hold) {
      const relay = o.relay();
      if (!relay) return;
      for (const p of (hold as Hold).parts) await deliver(relay, "budget_release", { token: p.token });
    },
  };
}
