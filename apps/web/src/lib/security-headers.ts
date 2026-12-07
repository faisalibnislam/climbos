// Security headers for every response, used by next.config.ts. Built once at
// build time from the public settings (Supabase address, GlitchTip DSN).
//
// Notes on the Content-Security-Policy:
// - script-src keeps 'unsafe-inline' because Next.js inlines its bootstrap
//   scripts and cached/prerendered pages can't carry a per-request nonce.
// - style-src keeps 'unsafe-inline' for the Puck editor and React style props,
//   and allows rsms.me for the Inter font the Puck stylesheet imports.
// - connect-src allows Supabase over https and wss (Realtime), GlitchTip, and
//   the relay that takes "Request a demo" (apps/relay/src/demo.ts, G38).
// - frame-src allows the Livoform embed block; the Puck editor's preview is a
//   srcdoc iframe, which needs no source.
// - frame-ancestors is 'none' everywhere except the page editor, which may be
//   framed by climbOS itself.

type Header = { key: string; value: string };
type Env = Record<string, string | undefined>;

function origin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function contentSecurityPolicy(env: Env, opts: { frameAncestors?: string } = {}): string {
  const dev = env.NODE_ENV === "development";
  const preview = env.VERCEL_ENV === "preview";
  const supabase = origin(env.NEXT_PUBLIC_SUPABASE_URL);
  const glitchtip = origin(env.NEXT_PUBLIC_SENTRY_DSN);
  const connect = ["'self'"];
  if (supabase) connect.push(supabase, supabase.replace(/^http/, "ws"));
  if (glitchtip) connect.push(glitchtip);
  // The landing page's demo form (app/(site)/demo/demo-form.tsx) posts to the relay; the Mac app has no such form.
  if (env.NEXT_PUBLIC_CLIMBOS_LOCAL !== "1") connect.push(origin(env.NEXT_PUBLIC_DEMO_REQUEST_URL) ?? "https://sync.climbos.app");
  if (dev) connect.push("ws:", "wss:");
  if (preview) connect.push("https://vercel.live", "wss://ws-us3.pusher.com");
  const script = ["'self'", "'unsafe-inline'"];
  if (dev) script.push("'unsafe-eval'");
  if (preview) script.push("https://vercel.live");
  const frame = ["'self'", "https://livoform.com"];
  // Forms whose server action redirects off-site (Polar checkout and portal,
  // Google and Livoform connections, Supabase sign-in) when they are submitted
  // before the page's JavaScript has loaded.
  const forms = ["'self'", "https://polar.sh", "https://sandbox.polar.sh", "https://accounts.google.com", "https://livoform.com"];
  if (supabase) forms.push(supabase);
  if (preview) frame.push("https://vercel.live");

  const directives = [
    "default-src 'self'",
    `script-src ${script.join(" ")}`,
    // rsms.me serves the Inter font that the Puck editor's stylesheet loads.
    "style-src 'self' 'unsafe-inline' https://rsms.me",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https://rsms.me",
    `connect-src ${connect.join(" ")}`,
    `frame-src ${frame.join(" ")}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    // blob: for media previews made in the browser (uploads before they're saved).
    "media-src 'self' blob: https:",
    "object-src 'none'",
    "base-uri 'self'",
    `form-action ${forms.join(" ")}`,
    `frame-ancestors ${opts.frameAncestors ?? "'none'"}`,
  ];
  // The Mac app serves this over plain http on 127.0.0.1; WebKit would upgrade its own files to https and fail.
  if (!dev && env.NEXT_PUBLIC_CLIMBOS_LOCAL !== "1") directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

export function securityHeaders(env: Env, opts: { frameAncestors?: string } = {}): Header[] {
  const framable = opts.frameAncestors === "'self'";
  const headers: Header[] = [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(env, opts) },
    { key: "X-Frame-Options", value: framable ? "SAMEORIGIN" : "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  ];
  // Two years, all subdomains. Not sent in development or the Mac app (plain http on this computer).
  if (env.NODE_ENV !== "development" && env.NEXT_PUBLIC_CLIMBOS_LOCAL !== "1") {
    headers.push({ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" });
  }
  return headers;
}

/** The `headers()` entries for next.config.ts. Later entries win for the same header. */
export function securityHeaderRoutes(env: Env) {
  return [
    { source: "/:path*", headers: securityHeaders(env) },
    { source: "/app/:slug/pages/:id/edit", headers: securityHeaders(env, { frameAncestors: "'self'" }) },
  ];
}
