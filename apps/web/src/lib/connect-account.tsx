"use client";

// One-click account connections in the desktop app. The web app's Connect
// buttons are plain links to /api/connections/<provider>/start (and Admin's
// /api/admin/seed-mailbox/<provider>/start), which the Next.js server
// answers. The desktop bundle has no server: the engine runs the sign-in
// instead (apps/mac/src/engine/desktop-api/connections.ts), opening the
// provider in the person's browser and taking the answer on a loopback
// address. This file turns those links into that flow without changing them:
//
//   installConnectLinks()   catches clicks on Connect links (call once; returns a cleanup)
//   connectAccount(target)  runs one connection and reports how it ended
//   connectTarget(href)     reads a Connect link (null for anything else)
//   loadConnectionEnv()     asks the engine which provider clients this Mac has, so presence checks
//                           such as mailboxOptions() show the right Connect buttons (await it in a page first)
//
// While the browser is out, a small panel shows a progress bar, what's
// happening and a Cancel button (the progress rule: every wait over 0.5 s).
import { useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ProgressBar } from "@/components/progress";
import { setDeploymentEnv } from "@/lib/deployment-env";

export type ConnectTarget = { provider: string; slug: string | null; next: string | null; label: string };
export type ConnectResult = { status: "done" | "failed" | "cancelled"; message: string | null; next: string | null };

const LABELS: Record<string, string> = {
  google: "Google",
  gmail: "Gmail",
  outlook: "Outlook",
  "seed-gmail": "Gmail",
  "seed-outlook": "Outlook",
  "google-ads": "Google Ads",
  "meta-ads": "Meta Ads",
  shopify: "Shopify",
  stripe: "Stripe",
  woocommerce: "WooCommerce",
  livoform: "Livoform",
  bluesky: "Bluesky",
  social: "your account",
};

/** The connection a Connect link starts, or null when it isn't one. */
export function connectTarget(href: string, base = "http://localhost"): ConnectTarget | null {
  let u: URL;
  try {
    u = new URL(href, base);
  } catch {
    return null;
  }
  // Only this window's own Connect links (another site's address is left alone).
  if (u.origin !== new URL(base).origin) return null;
  const seed = /^\/api\/admin\/seed-mailbox\/(gmail|outlook)\/start$/.exec(u.pathname);
  if (seed) return { provider: `seed-${seed[1]}`, slug: null, next: "/admin/outreach-engine", label: LABELS[`seed-${seed[1]}`]! };
  const m = /^\/api\/connections\/(?:(mailbox|social)\/)?([a-z-]+)\/start$/.exec(u.pathname);
  if (!m) return null;
  const provider = m[1] === "social" ? "social" : m[2]!;
  return { provider, slug: u.searchParams.get("ws"), next: u.searchParams.get("next"), label: LABELS[provider] ?? "the account" };
}

let available: Promise<void> | null = null;

/** Which provider clients this Mac has (names only), handed to lib/deployment-env.ts. Loaded once per window. */
export function loadConnectionEnv(): Promise<void> {
  available ??= post<{ set: string[] }>("/__climbos/connections/available", {})
    .then((r) => setDeploymentEnv(r.set))
    .catch(() => {
      available = null;
    });
  return available;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await r.json().catch(() => ({}))) as T & { message?: string };
  if (!r.ok) throw new Error(data.message ?? `climbOS couldn't do that (${r.status}).`);
  return data;
}

/** Runs one connection through the engine; resolves when it's connected, failed or cancelled. */
export async function connectAccount(target: ConnectTarget, opts: { signal?: AbortSignal; onStarted?: (flow: string) => void } = {}): Promise<ConnectResult> {
  let flow: string;
  try {
    flow = (await post<{ flow: string }>("/__climbos/connections/start", { provider: target.provider, slug: target.slug, next: target.next })).flow;
  } catch (e) {
    return { status: "failed", message: e instanceof Error ? e.message : "We couldn't start connecting. Try again.", next: null };
  }
  opts.onStarted?.(flow);
  for (;;) {
    if (opts.signal?.aborted) {
      await post("/__climbos/connections/cancel", { flow }).catch(() => null);
      return { status: "cancelled", message: null, next: null };
    }
    await new Promise((r) => setTimeout(r, 1000));
    const s = await post<{ status: string; message: string | null; next: string | null }>("/__climbos/connections/status", { flow }).catch(
      (e: unknown) => ({ status: "failed", message: e instanceof Error ? e.message : null, next: null }),
    );
    if (s.status !== "waiting") return { status: s.status as ConnectResult["status"], message: s.message, next: s.next };
  }
}

// ---- the panel ----

type PanelState = { target: ConnectTarget; phase: "waiting" | ConnectResult["status"]; message: string | null; cancel: () => void; close: () => void };

function ConnectPanel({ state }: { state: PanelState }) {
  const { target, phase, message } = state;
  const [since] = useState(() => Date.now());
  const [now, setNow] = useState(since);
  useEffect(() => {
    if (phase !== "waiting") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase]);
  const slow = phase === "waiting" && now - since > 20_000;
  return (
    <div role="status" aria-live="polite" className="fixed bottom-4 right-4 z-50 flex w-80 flex-col gap-2 rounded-card border border-line bg-surface p-4 shadow-lg">
      <p className="text-ui font-medium text-fg">
        {phase === "waiting" ? `Connecting ${target.label}` : phase === "done" ? `${target.label} is connected` : phase === "cancelled" ? "Not connected" : `Couldn't connect ${target.label}`}
      </p>
      <ProgressBar label={`Connecting ${target.label}`} tone={phase === "waiting" ? "working" : phase === "done" ? "done" : "failed"} />
      <p className="text-meta text-fg-2">
        {phase === "waiting"
          ? slow
            ? `Still waiting for you to finish in your browser. Sign in to ${target.label} there and allow access.`
            : `Sign in to ${target.label} in your browser and allow access. This window updates on its own.`
          : (message ?? (phase === "cancelled" ? "Nothing was connected." : ""))}
      </p>
      <div className="flex justify-end">
        {phase === "waiting" ? (
          <button type="button" onClick={state.cancel} className="h-8 rounded-control px-3 text-ui text-fg-2 hover:bg-hover hover:text-fg">
            Cancel
          </button>
        ) : (
          <button type="button" onClick={state.close} className="h-8 rounded-control px-3 text-ui text-fg-2 hover:bg-hover hover:text-fg">
            Close
          </button>
        )}
      </div>
    </div>
  );
}

let root: Root | null = null;
let busy = false;

function render(state: PanelState | null) {
  if (!root) {
    const el = document.createElement("div");
    el.dataset.climbosConnect = "";
    document.body.appendChild(el);
    root = createRoot(el);
  }
  root.render(state ? <ConnectPanel state={state} /> : null);
}

/** Runs a connection with the panel; afterwards opens where the link said to come back to (or reloads the page's data). */
export async function connectWithPanel(target: ConnectTarget, after: (next: string | null) => void): Promise<void> {
  if (busy) return;
  busy = true;
  const abort = new AbortController();
  const close = () => render(null);
  const base = { target, cancel: () => abort.abort(), close };
  render({ ...base, phase: "waiting", message: null });
  const result = await connectAccount(target, { signal: abort.signal });
  busy = false;
  render({ ...base, phase: result.status, message: result.message });
  if (result.status === "done") {
    after(result.next);
    setTimeout(close, 4000);
  }
}

/** The address a GET form would open (Connect forms such as Shopify's store address or Bluesky's handle), or null. */
export function formHref(form: HTMLFormElement): string | null {
  const action = form.getAttribute("action");
  if (!action || (form.getAttribute("method") ?? "get").toLowerCase() !== "get") return null;
  const query = new URLSearchParams();
  for (const [k, v] of new FormData(form)) if (typeof v === "string") query.append(k, v);
  const q = query.toString();
  return q ? `${action}${action.includes("?") ? "&" : "?"}${q}` : action;
}

/** Catches Connect links and Connect forms anywhere in the window and runs them through the engine. Returns a cleanup. */
export function installConnectLinks(after: (next: string | null) => void): () => void {
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    const target = a ? connectTarget(a.getAttribute("href") ?? "", window.location.href) : null;
    if (!target) return;
    // Stopped here (document, capture) so the page's own handlers (a link component, LinkForm's navigation) never run.
    e.preventDefault();
    e.stopPropagation();
    void connectWithPanel(target, after);
  };
  const onSubmit = (e: SubmitEvent) => {
    if (e.defaultPrevented) return;
    const form = e.target instanceof HTMLFormElement ? e.target : null;
    const href = form ? formHref(form) : null;
    const target = href ? connectTarget(href, window.location.href) : null;
    if (!target) return;
    e.preventDefault();
    e.stopPropagation();
    void connectWithPanel(target, after);
  };
  document.addEventListener("click", onClick, true);
  document.addEventListener("submit", onSubmit, true);
  return () => {
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("submit", onSubmit, true);
  };
}
