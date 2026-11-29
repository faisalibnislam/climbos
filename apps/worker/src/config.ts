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
  logLevel: Level;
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
    logLevel: parseLevel(env.LOG_LEVEL),
  };
  if (bad.length) throw new ConfigError(`Worker settings are not valid: ${bad.join("; ")}.`);
  return config;
}
