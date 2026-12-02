// The interface's one bridge to climbOS for Mac (docs/native-rust-plan.md section 5, item 6), after Folevi for Mac's
// mac-bridge.js. The app's side is apps/mac/src-tauri/src/desktop/bridge.rs.
//
//   desktop.call(plugin, method, options)  → a promise of the app's answer, or a DesktopError { code, message }
//   desktop.on(plugin, event, listener)    → the app's events for this window; returns the function that stops
//   desktop.has(capability)                → whether this build offers an optional feature (listed at startup)
//
// Options or answers over 256 KB travel through climbos://localhost/__climbos/bridge/<id> instead of the message.
// Only the interface's main frame on climbos:// talks to the app; anywhere else (the website, tests, a frame)
// `desktop.available` is false and calls reject with code "unavailable".
//
// Where a call goes is decided here and in the app, never by the page: today every plugin is answered by the Rust
// shell, and in Phase 2 and 3 the shell routes plugins whose code moves from Node to Rust without page changes.

export type DesktopErrorCode = "unavailable" | "not_allowed" | "invalid_argument" | "io";

export class DesktopError extends Error {
  readonly code: DesktopErrorCode;
  constructor(code: DesktopErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "DesktopError";
  }
}

/** What the app said at startup (window.__CLIMBOS_DESKTOP__, set before the page's first paint). */
export type DesktopBoot = { platform: "mac" | "windows"; version: string; capabilities: string[]; window: string };

type Envelope = { ok: true; value?: unknown; bodyId?: string } | { ok: false; error?: { code?: string; message?: string } };
type Invoke = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
type Listener = (data: unknown) => void;

/** Options or answers bigger than this go through the scheme. */
export const LIMIT = 256 * 1024;
const BODY_PATH = "/__climbos/bridge/";

type DesktopWindow = Window & {
  __CLIMBOS_DESKTOP__?: DesktopBoot;
  __TAURI_INTERNALS__?: { invoke?: Invoke };
  __climbosDesktopEmit?: (plugin: string, event: string, data: unknown) => void;
  __climbosDesktopQueue?: [string, string, unknown][];
};

const CODES: DesktopErrorCode[] = ["unavailable", "not_allowed", "invalid_argument", "io"];

function failure(e: { code?: string; message?: string } | undefined): DesktopError {
  const code = CODES.includes(e?.code as DesktopErrorCode) ? (e!.code as DesktopErrorCode) : "io";
  return new DesktopError(code, e?.message || "climbOS couldn't do that.");
}

let ids = 0;
function newId(): string {
  ids += 1;
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : Math.random().toString(36).slice(2);
  return `c${ids}${rand}`.slice(0, 64);
}

export type DesktopBridge = {
  readonly available: boolean;
  readonly boot: DesktopBoot | null;
  has(capability: string): boolean;
  call<T = Record<string, unknown>>(plugin: string, method: string, options?: Record<string, unknown>): Promise<T>;
  /** Like call, but resolves null instead of failing (for calls whose answer only improves things). */
  quietly<T = Record<string, unknown>>(plugin: string, method: string, options?: Record<string, unknown>): Promise<T | null>;
  on(plugin: string, event: string, listener: Listener): () => void;
};

/** The bridge for a window (the real one, or a test's). */
export function createBridge(win: DesktopWindow | undefined): DesktopBridge {
  const boot = win?.__CLIMBOS_DESKTOP__ ?? null;
  const invoke = win?.__TAURI_INTERNALS__?.invoke;
  const inMainFrame = !!win && win.top === win;
  const available = !!(boot && invoke && inMainFrame && win.location.protocol === "climbos:");
  const listeners = new Map<string, Set<Listener>>();
  const key = (plugin: string, event: string) => `${plugin}\u0000${event}`;

  // Events nobody listens to yet (they arrived before the page's listener mounted) wait for the first listener of
  // their kind, at most 50.
  const unheard: [string, string, unknown][] = [];
  const deliver = (plugin: string, event: string, data: unknown) => {
    const set = listeners.get(key(plugin, event));
    if (!set?.size) {
      unheard.push([plugin, event, data]);
      if (unheard.length > 50) unheard.shift();
      return;
    }
    for (const l of [...set]) {
      try {
        l(data);
      } catch {
        // A listener failing changes nothing for the others.
      }
    }
  };
  if (available && win) {
    // Events that arrived before this client loaded wait in the boot script's queue.
    const early = win.__climbosDesktopQueue ?? [];
    win.__climbosDesktopEmit = deliver;
    win.__climbosDesktopQueue = [];
    early.forEach(([p, e, d]) => deliver(p, e, d));
  }

  const answer = async (raw: unknown): Promise<unknown> => {
    const r = raw as Envelope | null;
    if (!r || typeof r !== "object") throw failure(undefined);
    if (!r.ok) throw failure(r.error);
    if (typeof r.bodyId === "string") {
      const res = await fetch(BODY_PATH + r.bodyId, { cache: "no-store" });
      if (!res.ok) throw new DesktopError("io", "climbOS couldn't read that answer.");
      return res.json();
    }
    return r.value === undefined ? {} : r.value;
  };

  const call = async <T,>(plugin: string, method: string, options: Record<string, unknown> = {}): Promise<T> => {
    if (!available || !invoke) throw new DesktopError("unavailable", "This needs climbOS for Mac.");
    let text: string;
    try {
      text = JSON.stringify(options);
    } catch {
      throw new DesktopError("invalid_argument", "climbOS couldn't send that.");
    }
    let args: Record<string, unknown>;
    if (text.length > LIMIT) {
      const id = newId();
      const res = await fetch(BODY_PATH + id, { method: "POST", body: text, headers: { "content-type": "application/json" } });
      if (!res.ok) throw new DesktopError("io", "climbOS couldn't send that.");
      args = { plugin, method, bodyId: id };
    } else {
      args = { plugin, method, options: JSON.parse(text) as unknown };
    }
    let raw: unknown;
    try {
      raw = await invoke("desktop_call", args);
    } catch {
      throw new DesktopError("unavailable", "climbOS couldn't reach the app.");
    }
    return (await answer(raw)) as T;
  };

  return {
    available,
    boot,
    has: (capability) => available && !!boot?.capabilities.includes(capability),
    call,
    quietly: <T,>(plugin: string, method: string, options?: Record<string, unknown>) => call<T>(plugin, method, options).catch((): T | null => null),
    on(plugin, event, listener) {
      const k = key(plugin, event);
      const set = listeners.get(k) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(k, set);
      for (let i = 0; i < unheard.length; ) {
        const [p, e, d] = unheard[i]!;
        if (key(p, e) === k) {
          unheard.splice(i, 1);
          queueMicrotask(() => listener(d));
        } else i += 1;
      }
      return () => set.delete(listener);
    },
  };
}

let shared: DesktopBridge | null = null;

/** The bridge of this window (created once). */
export function desktopBridge(): DesktopBridge {
  if (!shared) shared = createBridge(typeof window === "undefined" ? undefined : (window as DesktopWindow));
  return shared;
}

/** Whether this page runs in climbOS for Mac (set on <html> before the first paint). */
export function isMacApp(doc: Document | undefined = typeof document === "undefined" ? undefined : document): boolean {
  return doc?.documentElement.getAttribute("data-desktop") === "mac";
}
