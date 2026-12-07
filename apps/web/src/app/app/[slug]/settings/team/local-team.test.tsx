// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/confirm";
import { LocalTeam } from "./local-team";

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

const people = [
  { email: "owner@example.com", role: "owner", status: "active", name: "Olive Owner" },
  { email: "sam@example.com", role: "admin", status: "active", name: "Sam Admin" },
  { email: "new@example.com", role: "member", status: "invited", name: null },
];

function engine(myRole: "owner" | "admin") {
  const calls: { path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ path: url, body: init?.body ? JSON.parse(String(init.body)) : null });
      const json = url === "/__climbos/team" ? { me: { email: myRole === "owner" ? "owner@example.com" : "sam@example.com", role: myRole }, canManage: true, people } : { ok: true, message: "sam@example.com is now the Owner. You're an Admin." };
      return new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
  return calls;
}

const show = () =>
  render(
    <ConfirmProvider>
      <LocalTeam aside={null} />
    </ConfirmProvider>,
  );

describe("Settings › Team in the Mac app: handing over ownership", () => {
  it("lets the Owner make an active teammate Owner after confirming in the app's dialog", async () => {
    const calls = engine("owner");
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Actions for Sam Admin" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Make Owner…" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/You become an Admin/)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Hand over ownership" }));
    await waitFor(() => expect(calls.find((c) => c.path === "/__climbos/team/transfer")?.body).toEqual({ email: "sam@example.com" }));
  });

  it("doesn't offer it for invited people or to Admins", async () => {
    engine("owner");
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Actions for new@example.com" }));
    await screen.findByRole("menuitem", { name: "Cancel invite" });
    expect(screen.queryByRole("menuitem", { name: "Make Owner…" })).toBeNull();
    cleanup();
    engine("admin");
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Actions for new@example.com" }));
    await screen.findByRole("menuitem", { name: "Cancel invite" });
    expect(screen.queryByRole("menuitem", { name: "Make Owner…" })).toBeNull();
  });
});
