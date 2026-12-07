import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

const res = (data: unknown) => ({ data, error: null, count: null });
const query = (data: unknown) => {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "order", "limit"]) q[m] = () => q;
  q.maybeSingle = () => Promise.resolve(res(data));
  q.then = (ok: (v: unknown) => unknown) => Promise.resolve(res(data)).then(ok);
  return q;
};
const ROWS: Record<string, unknown> = {
  partners: { id: "p", name: "Ada", kind: "affiliate", stage: "active", commission_rate: 10 },
  tracked_links: [{ id: "l1", code: "ada10", destination: "https://shop.example/x", discount_code: null, clicks: 3 }],
  commissions: [],
};
vi.mock("@/lib/workspaces", () => ({ workspaceBySlug: async () => ({ id: "w", name: "W", role: "owner" }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: (t: string) => query(ROWS[t] ?? []), rpc: () => Promise.resolve(res([])) }),
}));
vi.mock("./forms", () => ({ CommissionForm: () => null, LinkForm: () => null }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "127.0.0.1:4123" }) }));
const relayInfo = vi.hoisted(() => ({ value: { relayUrl: "https://sync.example.test", team: true } as Record<string, unknown> | null }));
vi.mock("@/desktop/data/engine", () => ({ engineApi: async () => relayInfo.value }));

/** The page's markup once its data has loaded (the async part under its Suspense). */
async function render(Page: (p: { params: Promise<{ slug: string; id: string }> }) => ReactElement) {
  let outer = Page({ params: Promise.resolve({ slug: "w", id: "00000000-0000-0000-0000-000000000001" }) });
  // The Mac app's twin returns the shared page with its own props: unwrap to the Suspense.
  while (typeof outer.type === "function") outer = (outer.type as (p: unknown) => ReactElement)(outer.props);
  const inner = (outer.props as { children: ReactElement }).children;
  const body = await (inner.type as (p: unknown) => Promise<ReactElement>)(inner.props);
  return renderToStaticMarkup(body);
}

describe("partner tracked links", () => {
  it("shows the link address on the web", async () => {
    const html = await render((await import("./page")).default);
    expect(html).toContain("/l/ada10");
  });

  it("shows the relay's address in the Mac app, never the Mac's own", async () => {
    relayInfo.value = { relayUrl: "https://sync.example.test", team: true };
    const html = await render((await import("./page.desktop")).default);
    expect(html).toContain("https://sync.example.test/l/ada10");
    expect(html).not.toContain("127.0.0.1");
  });

  it("hides link addresses in the Mac app without climbOS cloud and says why", async () => {
    relayInfo.value = { relayUrl: "", team: false };
    const html = await render((await import("./page.desktop")).default);
    expect(html).not.toContain("/l/ada10");
    expect(html).not.toContain("127.0.0.1");
    expect(html).toContain("needs a public address");
    expect(html).toContain("shop.example/x");
  });
});
