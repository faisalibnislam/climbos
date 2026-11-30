// Reads the worker's settings from the environment. Error messages name the
// missing or bad variables, never their values.

import { parseLevel, type Level } from "./log";

export type Config = {
  databaseUrl: string;
  /** PEM of the database's CA (Supabase: Database settings > SSL). Optional. */
  databaseCaCert: string | undefined;
  port: number;
  concurrency: number;
  maxPoolSize: number;
  pagespeedApiKey: string | undefined;
  /** SOCRATA_APP_TOKEN: raises the city open-data portals' rate limits for Find's licence source. Optional. */
  socrataAppToken: string | undefined;
  logLevel: Level;
  /** The journey send runner. Off (the tick does nothing) unless all of these are set. */
  journeys: JourneysConfig | undefined;
  /** Social posting (publish_due_posts). Without CONNECTIONS_KEY every post is a dry run. */
  social: SocialConfig;
  /** Overture Maps Places as a second map source (DuckDB over public S3). On unless OVERTURE_ENABLED=false. */
  overture: { enabled: boolean; maxBoxes: number; memoryLimitMb: number; threads: number };
  /**
   * Reading pages that scripts build through a headless browser already
   * installed (CLIMBOS_RENDER: "auto" finds Chrome, Edge, Brave or Chromium;
   * "on" needs CLIMBOS_RENDER_BROWSER; off by default, so servers don't).
   */
  render: { enabled: boolean; executablePath: string | null };
};

export type SocialConfig = {
  /** CONNECTIONS_KEY, the same key the web app seals connections with. Never logged. */
  connectionsKey: Buffer | undefined;
  /** For renewing X and LinkedIn tokens; optional (without them those accounts need reconnecting when tokens expire). */
  refreshClients: { x?: { clientId: string; clientSecret: string }; linkedin?: { clientId: string; clientSecret: string } };
  /** SUPABASE_URL and SUPABASE_SECRET_KEY, for signed links to uploaded post media. Optional. */
  storage?: { supabaseUrl: string; secretKey: string };
  /** APP_URL and BLUESKY_OAUTH_PRIVATE_KEY (the web app's), to restore Bluesky OAuth sessions. Without them Bluesky posts are skipped. */
  bluesky?: { appUrl: string; privateKey: string };
};

export type JourneysConfig = {
  supabaseUrl: string;
  /** Supabase secret key (service role). Never logged. */
  supabaseSecretKey: string;
  unsubscribeSecret: string;
  appUrl: string;
  /** Empty means dry run: receipts are marked skipped and nothing is sent. */
  fromEmail: string;
};

export class ConfigError extends Error {
  override name = "ConfigError";
}

function int(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number, bad: string[]): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    bad.push(`${name} must be a whole number from ${min} to ${max}`);
    return fallback;
  }
  return n;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const bad: string[] = [];
  const databaseUrl = env.DATABASE_URL?.trim() ?? "";
  if (!databaseUrl) bad.push("DATABASE_URL is required");
  else if (!/^postgres(ql)?:\/\//.test(databaseUrl)) bad.push("DATABASE_URL must start with postgres:// or postgresql://");
  const config: Config = {
    databaseUrl,
    databaseCaCert: env.DATABASE_CA_CERT?.trim() || undefined,
    port: int(env, "PORT", 8080, 1, 65535, bad),
    concurrency: int(env, "WORKER_CONCURRENCY", 4, 1, 32, bad),
    maxPoolSize: int(env, "DATABASE_POOL_SIZE", 8, 2, 50, bad),
    pagespeedApiKey: env.PAGESPEED_API_KEY?.trim() || undefined,
    socrataAppToken: env.SOCRATA_APP_TOKEN?.trim() || undefined,
    logLevel: parseLevel(env.LOG_LEVEL),
    journeys: readJourneys(env, bad),
    social: readSocial(env, bad),
    overture: {
      enabled: !/^(false|0|off|no)$/i.test(env.OVERTURE_ENABLED?.trim() ?? ""),
      maxBoxes: int(env, "OVERTURE_MAX_BOXES", 3, 1, 5, bad),
      memoryLimitMb: int(env, "OVERTURE_MEMORY_MB", 192, 64, 2048, bad),
      threads: int(env, "OVERTURE_THREADS", 2, 1, 8, bad),
    },
    render: readRender(env, bad),
  };
  if (bad.length) throw new ConfigError(`Worker settings are not valid: ${bad.join("; ")}.`);
  return config;
}

/** Journeys run only with Supabase, an unsubscribe secret and the app's address; a half-set group is an error. */
function readJourneys(env: NodeJS.ProcessEnv, bad: string[]): JourneysConfig | undefined {
  const supabaseUrl = env.SUPABASE_URL?.trim() ?? "";
  const supabaseSecretKey = env.SUPABASE_SECRET_KEY?.trim() ?? "";
  const unsubscribeSecret = env.UNSUBSCRIBE_SECRET?.trim() ?? "";
  const appUrl = env.APP_URL?.trim() ?? "";
  if (!supabaseUrl && !supabaseSecretKey && !unsubscribeSecret && !appUrl) return undefined;
  const before = bad.length;
  if (!/^https?:\/\/[^/]+/.test(supabaseUrl)) bad.push("SUPABASE_URL must be the project's https:// address");
  if (!supabaseSecretKey) bad.push("SUPABASE_SECRET_KEY is required with SUPABASE_URL");
  if (unsubscribeSecret.length < 32) bad.push("UNSUBSCRIBE_SECRET must be at least 32 characters");
  if (!/^https?:\/\/[^/]+/.test(appUrl)) bad.push("APP_URL must be the app's public address, like https://climbos.app");
  if (bad.length > before) return undefined;
  return { supabaseUrl, supabaseSecretKey, unsubscribeSecret, appUrl, fromEmail: env.JOURNEYS_FROM_EMAIL?.trim() ?? "" };
}

function readSocial(env: NodeJS.ProcessEnv, bad: string[]): SocialConfig {
  const raw = env.CONNECTIONS_KEY?.trim() ?? "";
  let connectionsKey: Buffer | undefined;
  if (raw) {
    const k = Buffer.from(raw, "base64");
    if (k.length === 32) connectionsKey = k;
    else bad.push("CONNECTIONS_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)");
  }
  const pair = (id: string, secret: string) => {
    const clientId = env[id]?.trim() ?? "";
    const clientSecret = env[secret]?.trim() ?? "";
    return clientId && clientSecret ? { clientId, clientSecret } : undefined;
  };
  const x = pair("X_CLIENT_ID", "X_CLIENT_SECRET");
  const linkedin = pair("LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET");
  const supabaseUrl = env.SUPABASE_URL?.trim() ?? "";
  const secretKey = env.SUPABASE_SECRET_KEY?.trim() ?? "";
  const storage = /^https?:\/\/[^/]+/.test(supabaseUrl) && secretKey ? { supabaseUrl, secretKey } : undefined;
  const blueskyKey = env.BLUESKY_OAUTH_PRIVATE_KEY?.trim() ?? "";
  const appUrl = env.APP_URL?.trim().replace(/\/+$/, "") ?? "";
  if (blueskyKey && !/^https:\/\/[^/:]+$/.test(appUrl)) bad.push("BLUESKY_OAUTH_PRIVATE_KEY needs APP_URL set to the app's public https address, like https://climbos.app");
  const bluesky = blueskyKey && /^https:\/\/[^/:]+$/.test(appUrl) ? { appUrl, privateKey: blueskyKey } : undefined;
  return {
    connectionsKey,
    refreshClients: { ...(x ? { x } : {}), ...(linkedin ? { linkedin } : {}) },
    ...(storage ? { storage } : {}),
    ...(bluesky ? { bluesky } : {}),
  };
}

function readRender(env: NodeJS.ProcessEnv, bad: string[]): Config["render"] {
  const mode = (env.CLIMBOS_RENDER?.trim() || "off").toLowerCase();
  const path = env.CLIMBOS_RENDER_BROWSER?.trim() || null;
  if (!["auto", "on", "off"].includes(mode)) bad.push("CLIMBOS_RENDER must be auto, on or off");
  if (mode === "on" && !path) bad.push("CLIMBOS_RENDER=on needs CLIMBOS_RENDER_BROWSER (the path to Chrome, Edge, Brave or Chromium)");
  return { enabled: mode === "auto" || (mode === "on" && !!path), executablePath: path };
}
