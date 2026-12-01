// next/headers in the desktop bundle. Pages read the theme and sidebar cookies
// the app keeps (document.cookie); there are no request headers in the window.

type Cookie = { name: string; value: string };

function jar(): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof document === "undefined") return out;
  for (const part of document.cookie.split(/;\s*/)) {
    if (!part) continue;
    const i = part.indexOf("=");
    const name = i < 0 ? part : part.slice(0, i);
    const raw = i < 0 ? "" : part.slice(i + 1);
    try {
      out.set(name, decodeURIComponent(raw));
    } catch {
      out.set(name, raw);
    }
  }
  return out;
}

export function cookieStore() {
  return {
    get(name: string): Cookie | undefined {
      const value = jar().get(name);
      return value === undefined ? undefined : { name, value };
    },
    getAll(name?: string): Cookie[] {
      return [...jar()].filter(([n]) => !name || n === name).map(([n, value]) => ({ name: n, value }));
    },
    has(name: string): boolean {
      return jar().has(name);
    },
    set(name: string | { name: string; value: string; maxAge?: number; path?: string }, value?: string, opts?: { maxAge?: number; path?: string }) {
      const c = typeof name === "string" ? { name, value: value ?? "", ...opts } : name;
      document.cookie = `${c.name}=${encodeURIComponent(c.value)}; Path=${c.path ?? "/"}${c.maxAge !== undefined ? `; Max-Age=${c.maxAge}` : ""}; SameSite=Lax`;
    },
    delete(name: string) {
      document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`;
    },
  };
}

export async function cookies() {
  return cookieStore();
}

export async function headers(): Promise<Headers> {
  const h = new Headers();
  if (typeof navigator !== "undefined") h.set("user-agent", navigator.userAgent);
  if (typeof window !== "undefined") {
    h.set("host", window.location.host);
    h.set("x-climbos-path", window.location.pathname);
  }
  return h;
}

export async function draftMode() {
  return { isEnabled: false, enable() {}, disable() {} };
}
