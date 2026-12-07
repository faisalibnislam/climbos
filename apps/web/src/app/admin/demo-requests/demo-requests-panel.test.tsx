// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/confirm";
import { DemoRequestsPanel, historyLine, type DemoRequest } from "./demo-requests-panel";

vi.mock("@/components/ui/toast", () => ({ toast: vi.fn(), ToastProvider: ({ children }: { children: React.ReactNode }) => children }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const req = (over: Partial<DemoRequest> = {}): DemoRequest => ({
  id: "0f6c1a52-6b1e-4c39-9f5b-2b8d1f0c9a01",
  name: "Ada Lovelace",
  email: "ada@example.com",
  company: "Engines Ltd",
  website: "engines.example",
  message: "More leads",
  status: "new",
  created_at: "2026-12-05T10:00:00Z",
  updated_at: "2026-12-05T10:00:00Z",
  handled_at: null,
  handled_by_email: null,
  invited_role: null,
  history: [{ at: "2026-12-05T10:00:00Z", what: "asked" }],
  on_team: false,
  ...over,
});

/** A fake engine: answers by path, records each call. */
function engine(requests: DemoRequest[], answers: Record<string, (body: Record<string, unknown>) => { status?: number; json: unknown }> = {}) {
  const calls: { path: string; body: Record<string, unknown> | null }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      calls.push({ path: url, body });
      const a = url === "/__climbos/team/demo-requests" ? { json: { requests, inTeam: true } } : (answers[url]?.(body ?? {}) ?? { status: 404, json: { message: "Not found." } });
      return new Response(JSON.stringify(a.json), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
    }),
  );
  return calls;
}

const show = () =>
  render(
    <ConfirmProvider>
      <DemoRequestsPanel />
    </ConfirmProvider>,
  );

describe("Admin › Demo requests", () => {
  it("writes each request's history line from its latest step", () => {
    expect(historyLine(req())).toBe("Asked 5 Dec 2026");
    expect(historyLine(req({ history: [{ at: "2026-12-05T10:00:00Z", what: "asked" }, { at: "2026-12-06T10:00:00Z", what: "asked_again" }] }))).toBe("Asked again on 6 Dec 2026 (first asked 5 Dec 2026)");
    expect(historyLine(req({ history: [{ at: "2026-12-07T09:00:00Z", what: "approved", by: "sam@example.com", role: "admin" }] }))).toBe("Approved by sam@example.com on 7 Dec 2026, invited as Admin");
    expect(historyLine(req({ history: [{ at: "2026-12-07T09:00:00Z", what: "declined", by: "sam@example.com" }] }))).toBe("Declined by sam@example.com on 7 Dec 2026");
  });

  it("lists new requests, filters, and shows a request's details and history", async () => {
    engine([req(), req({ id: "0f6c1a52-6b1e-4c39-9f5b-2b8d1f0c9a02", name: "Grace Hopper", email: "grace@example.com", status: "declined", history: [{ at: "2026-12-07T09:00:00Z", what: "declined", by: "sam@example.com" }] })]);
    show();
    await screen.findByText("Ada Lovelace");
    expect(screen.queryByText("Grace Hopper")).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: /Declined 1/ }));
    expect(await screen.findByText("Grace Hopper")).toBeTruthy();
    await userEvent.click(screen.getByRole("radio", { name: /New 1/ }));
    await userEvent.click(screen.getByRole("button", { name: /Ada Lovelace/ }));
    expect(screen.getByText("More leads")).toBeTruthy();
    expect(screen.getByText(/Asked for a demo/)).toBeTruthy();
  });

  it("approves with the role chosen in the app's own dialog", async () => {
    const calls = engine([req()], { "/__climbos/team/demo-requests/decide": () => ({ json: { ok: true, message: "ada@example.com is invited as an Admin." } }) });
    show();
    await screen.findByText("Ada Lovelace");
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/No email is sent/)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("radio", { name: "Admin" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Approve and invite" }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith("/decide"))).toBe(true));
    expect(calls.find((c) => c.path.endsWith("/decide"))!.body).toEqual({ id: "0f6c1a52-6b1e-4c39-9f5b-2b8d1f0c9a01", approve: true, role: "admin" });
  });

  it("declines only after a yes", async () => {
    const calls = engine([req()], { "/__climbos/team/demo-requests/decide": () => ({ json: { ok: true, message: "Declined." } }) });
    show();
    await screen.findByText("Ada Lovelace");
    await userEvent.click(screen.getByRole("button", { name: "Decline" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(calls.find((c) => c.path.endsWith("/decide"))?.body).toEqual({ id: "0f6c1a52-6b1e-4c39-9f5b-2b8d1f0c9a01", approve: false }));
  });

  it("Check now shows the team tag when the relay sends requests elsewhere", async () => {
    engine([], { "/__climbos/team/demo-requests/check": () => ({ json: { ok: false, setup: { tag: "abc123def456", configured: false }, message: "Set INTAKE_TEAM." } }) });
    show();
    await screen.findByText("No new requests");
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(await screen.findByText("The relay isn't taking demo requests yet")).toBeTruthy();
    expect(screen.getByText("abc123def456")).toBeTruthy();
  });
});
