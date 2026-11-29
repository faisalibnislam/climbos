// Structured JSON logs, one object per line, with secrets taken out.
//
// Anything under a key that looks secret is replaced, and credentials or
// keys inside URLs are masked, so a stray connection string or API key in an
// error message never reaches the log store.

export type Level = "debug" | "info" | "warn" | "error";
export type Fields = Record<string, unknown>;

export interface Log {
  debug(msg: string, fields?: Fields): void;
  info(msg: string, fields?: Fields): void;
  warn(msg: string, fields?: Fields): void;
  error(msg: string, fields?: Fields): void;
  child(fields: Fields): Log;
}

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY = /pass(word)?|secret|token|api[-_]?key|apikey|authorization|cookie|credential|private|database_?url|connection_?string|dsn/i;
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+(:[^/\s@]*)?@/gi;
const SECRET_PARAM = /([?&](?:key|api_?key|token|access_token|secret|password|sig|signature)=)[^&\s#]+/gi;
// Meta user and page tokens start "EAA"; providers sometimes quote them back in errors.
const META_TOKEN = /\bEAA[A-Za-z0-9]{16,}/g;
const BEARER = /(\bBearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi;
const REDACTED = "[redacted]";

export function redactString(s: string): string {
  return s
    .replace(URL_CREDENTIALS, `$1${REDACTED}@`)
    .replace(SECRET_PARAM, `$1${REDACTED}`)
    .replace(META_TOKEN, REDACTED)
    .replace(BEARER, `$1${REDACTED}`);
}

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[deep]";
  if (typeof value === "string") return redactString(value);
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
      ...(value.stack ? { stack: redactString(value.stack) } : {}),
    };
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Fields = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? REDACTED : redact(v, depth + 1);
    return out;
  }
  return value;
}

export function parseLevel(s: string | undefined): Level {
  const l = (s ?? "").toLowerCase();
  return l === "debug" || l === "info" || l === "warn" || l === "error" ? l : "info";
}

export function createLog(
  opts: { level?: Level; write?: (line: string) => void; base?: Fields; now?: () => Date } = {},
): Log {
  const min = ORDER[opts.level ?? "info"];
  const write = opts.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const now = opts.now ?? (() => new Date());
  const make = (base: Fields): Log => {
    const emit = (level: Level, msg: string, fields?: Fields) => {
      if (ORDER[level] < min) return;
      const entry = redact({ ...base, ...fields }) as Fields;
      write(JSON.stringify({ time: now().toISOString(), level, msg: redactString(msg), ...entry }));
    };
    return {
      debug: (m, f) => emit("debug", m, f),
      info: (m, f) => emit("info", m, f),
      warn: (m, f) => emit("warn", m, f),
      error: (m, f) => emit("error", m, f),
      child: (f) => make({ ...base, ...f }),
    };
  };
  return make({ service: "climbos-worker", ...opts.base });
}
