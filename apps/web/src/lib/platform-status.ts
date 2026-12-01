import "server-only";
import { livoformConfigured } from "./livoform";
import { workerEnabled } from "./jobs";

// What is set up on this deployment, for the staff "Platform status" page.
// Only checks whether each environment variable is present; values are never
// read out or returned.

export type IntegrationCheck = {
  id: string;
  label: string;
  /** What it powers, in a few words. */
  powers: string;
  /** Every name here must be set. */
  env: string[];
  /** At least one name in each group must be set. */
  anyOf?: string[][];
  /** Set but not required: shown as a hint. */
  optional?: string[];
  /** What customers see while it is missing. */
  whenMissing: string;
};

export type IntegrationGroup = { label: string; checks: IntegrationCheck[] };

export const INTEGRATIONS: IntegrationGroup[] = [
  {
    label: "Core",
    checks: [
      { id: "supabase", label: "Supabase", powers: "Sign-in and the database", env: ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"], whenMissing: "Nothing works." },
      { id: "supabase_secret", label: "Supabase service key", powers: "Journey sending, provider webhooks, included AI", env: ["SUPABASE_SECRET_KEY"], whenMissing: "Included AI is off and provider webhooks are ignored." },
      { id: "app_url", label: "Public address", powers: "Links in emails, OAuth callbacks", env: ["APP_URL"], whenMissing: "Links fall back to climbos.app." },
      { id: "connections_key", label: "Encryption key", powers: "Sealing every stored token and key", env: ["CONNECTIONS_KEY"], whenMissing: "No account can be connected and no key can be saved." },
      { id: "unsubscribe", label: "Unsubscribe signing", powers: "One-click unsubscribe links", env: ["UNSUBSCRIBE_SECRET"], whenMissing: "Unsubscribe links don't work." },
    ],
  },
  {
    label: "Google",
    checks: [
      { id: "google", label: "Google sign-in client", powers: "Measure (Search Console, Analytics)", env: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"], whenMissing: "Connect Google shows “Coming soon”." },
      { id: "pagespeed", label: "PageSpeed Insights", powers: "Speed scores in the growth plan", env: ["PAGESPEED_API_KEY"], whenMissing: "Audits run with Google's shared quota and may miss speed scores." },
      { id: "google_ads", label: "Google Ads", powers: "Connecting Google Ads accounts", env: ["GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "CONNECTIONS_KEY"], whenMissing: "Google Ads shows “Coming soon”; accounts can still be added by id." },
    ],
  },
  {
    label: "Email",
    checks: [
      { id: "resend", label: "Resend sending", powers: "Journey emails, invites, sending domains", env: ["RESEND_API_KEY", "JOURNEYS_FROM_EMAIL"], whenMissing: "Journeys say sending is coming soon and record messages as skipped." },
      { id: "resend_webhook", label: "Resend events", powers: "Bounces, complaints and opens", env: ["RESEND_WEBHOOK_SECRET"], whenMissing: "Bounce and complaint rates aren't tracked." },
      { id: "reacher", label: "Email checks", powers: "Verifying lead email addresses (or the Reacher key under API keys)", env: ["REACHER_URL"], optional: ["REACHER_SECRET", "REACHER_FROM_EMAIL", "REACHER_HELLO_NAME"], whenMissing: "Lead emails stay unverified unless the Reacher key is saved under API keys." },
    ],
  },
  {
    label: "AI and billing",
    checks: [
      { id: "ai_gateway", label: "AI Gateway", powers: "Included AI when no platform AI key is saved", env: [], anyOf: [["AI_GATEWAY_API_KEY"]], whenMissing: "Included AI needs an Anthropic or OpenAI key under API keys." },
      { id: "polar", label: "Polar", powers: "Plans, credit top-ups, invoices", env: ["POLAR_ACCESS_TOKEN", "POLAR_WEBHOOK_SECRET"], optional: ["POLAR_SERVER"], whenMissing: "Billing shows the plan and credits staff set, with no checkout. Skipped for now: climbOS is invite-only and staff set plans in the admin console." },
    ],
  },
  {
    label: "Connections",
    checks: [
      { id: "livoform", label: "Livoform", powers: "Forms, quizzes and survey imports", env: ["CONNECTIONS_KEY"], anyOf: [["LIVOFORM_CLIENT_ID", "APP_URL"]], optional: ["LIVOFORM_URL"], whenMissing: "The Livoform card shows “Coming soon”." },
      { id: "meta", label: "Meta app", powers: "Meta ads, Facebook and Instagram posts", env: ["META_APP_ID", "META_APP_SECRET", "CONNECTIONS_KEY"], optional: ["META_ADS_LOGIN_CONFIG_ID"], whenMissing: "Meta shows “Coming soon”." },
      { id: "threads", label: "Threads", powers: "Posting to Threads", env: ["CONNECTIONS_KEY"], anyOf: [["THREADS_APP_ID", "META_APP_ID"], ["THREADS_APP_SECRET", "META_APP_SECRET"]], whenMissing: "Threads shows “Coming soon”." },
      { id: "linkedin", label: "LinkedIn", powers: "Posting to LinkedIn", env: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET", "CONNECTIONS_KEY"], whenMissing: "LinkedIn shows “Coming soon”." },
      { id: "x", label: "X", powers: "Posting to X", env: ["X_CLIENT_ID", "X_CLIENT_SECRET", "CONNECTIONS_KEY"], whenMissing: "X shows “Coming soon”." },
      { id: "push", label: "Browser push", powers: "Notifications on people's devices", env: ["NEXT_PUBLIC_VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"], optional: ["VAPID_SUBJECT"], whenMissing: "The browser notifications switch is hidden." },
    ],
  },
  {
    label: "Background and monitoring",
    checks: [
      { id: "worker", label: "Background worker", powers: "Lead searches, audits, enrichment, big CSV imports, store syncs, Livoform imports, journeys, webhooks, publishing", env: ["WORKER_ENABLED"], whenMissing: "Lead searches, audits, imports and store syncs run inside the page, with smaller limits. Nothing posts or sends on a schedule." },
      { id: "errors", label: "Error tracking", powers: "GlitchTip or Sentry reports", env: [], anyOf: [["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"]], optional: ["SENTRY_ENVIRONMENT"], whenMissing: "Errors only reach the server logs." },
    ],
  },
];

export type CheckResult = { state: "ok" | "partial" | "missing"; missing: string[]; optionalSet: string[] };

const isSet = (env: Record<string, string | undefined>, name: string) => Boolean(env[name]?.trim());

// The desktop app has no server environment in its window: its Platform status
// pages first ask the engine which of these names are set on this Mac (never
// the values) and hand the answer here (app/admin/deployment-env.desktop.ts).
let deploymentEnv: Record<string, string | undefined> | null = null;

/** Every environment name the checks read, for asking the engine which are set. */
export const CHECKED_NAMES: string[] = [
  ...new Set(INTEGRATIONS.flatMap((g) => g.checks.flatMap((c) => [...c.env, ...(c.anyOf ?? []).flat(), ...(c.optional ?? [])]))),
];

/** Desktop app: the names set on this Mac, as an environment whose values are placeholders. */
export function setDeploymentEnv(setNames: string[]): void {
  deploymentEnv = Object.fromEntries(setNames.map((n) => [n, n === "WORKER_ENABLED" ? "true" : "set"]));
}

/** Whether one integration is configured, and which names are missing. */
export function evaluate(check: IntegrationCheck, env: Record<string, string | undefined> = deploymentEnv ?? process.env): CheckResult {
  const missing = check.env.filter((n) => !isSet(env, n));
  for (const group of check.anyOf ?? []) {
    if (!group.some((n) => isSet(env, n))) missing.push(group.join(" or "));
  }
  // A couple of checks need more than presence.
  if (check.id === "worker" && !missing.length && !workerEnabled(env)) missing.push("WORKER_ENABLED=true");
  if (check.id === "livoform" && !missing.length && !livoformConfigured()) missing.push("APP_URL (public https) or LIVOFORM_CLIENT_ID");
  const required = check.env.length + (check.anyOf?.length ?? 0);
  const state = missing.length === 0 ? "ok" : missing.length < required ? "partial" : "missing";
  return { state, missing, optionalSet: (check.optional ?? []).filter((n) => isSet(env, n)) };
}
