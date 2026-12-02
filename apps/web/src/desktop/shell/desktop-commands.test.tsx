// @vitest-environment jsdom
// The main window's commands from the Mac app (desktop-commands.tsx): menu bar page commands, and Approve from an
// approval's notification, which runs as the person signed in and says what happened.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopBridge } from "@/lib/desktop/bridge";

const decided: Record<string, string>[] = [];
let answer: { ok?: string; error?: string } = { ok: "Approved." };
vi.mock("@/app/actions", () => ({
  decideApproval: async (_: unknown, fd: FormData) => {
    decided.push(Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)])));
    return answer;
  },
}));
vi.mock("@/components/ui/toast", () => ({ toast: vi.fn() }));

const { approveFromNotification, runCommand } = await import("./desktop-commands");
const { PALETTE_EVENT, SIDEBAR_TOGGLE_EVENT } = await import("@/app/app/[slug]/sidebar-frame");

function fakeBridge() {
  const sent: { plugin: string; method: string; options?: Record<string, unknown> }[] = [];
  const bridge = {
    available: true,
    boot: null,
    has: () => true,
    call: async () => ({}),
    quietly: async (plugin: string, method: string, options?: Record<string, unknown>) => {
      sent.push({ plugin, method, options });
      return {};
    },
    on: () => () => {},
  } as unknown as DesktopBridge;
  return { bridge, sent };
}

afterEach(() => {
  decided.length = 0;
  document.body.innerHTML = "";
});

describe("menu bar commands in the page", () => {
  it("navigate, go back, open search, toggle the sidebar and open Quick Add", async () => {
    const { bridge, sent } = fakeBridge();
    const navigate = vi.fn();
    const back = vi.fn();
    const deps = { navigate, back, forward: vi.fn(), slug: "acme", bridge };
    await runCommand("go.leads", deps);
    expect(navigate).toHaveBeenCalledWith("/app/acme/leads");
    await runCommand("go.back", deps);
    expect(back).toHaveBeenCalled();
    const palette = vi.fn();
    const sidebar = vi.fn();
    window.addEventListener(PALETTE_EVENT, palette);
    window.addEventListener(SIDEBAR_TOGGLE_EVENT, sidebar);
    await runCommand("edit.search", deps);
    await runCommand("view.sidebar", deps);
    expect(palette).toHaveBeenCalledTimes(1);
    expect(sidebar).toHaveBeenCalledTimes(1);
    // Find goes to the page's own search field when it has one.
    document.body.innerHTML = '<main><input type="search" aria-label="Filter"></main>';
    await runCommand("edit.find", deps);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Filter");
    expect(palette).toHaveBeenCalledTimes(1);
    await runCommand("file.new-company", deps);
    expect(sent).toContainEqual({ plugin: "QuickAdd", method: "open", options: { mode: "company" } });
    // Share presses the page's Share button.
    const click = vi.fn();
    document.body.innerHTML = '<button data-share-target="">Share…</button>';
    document.querySelector("button")!.addEventListener("click", click);
    await runCommand("file.share", deps);
    expect(click).toHaveBeenCalled();
  });
});

describe("Approve from a notification", () => {
  const id = "0b8f6a2e-6c1d-4f2a-9a57-3d2b1c0e9f11";

  it("approves as the person signed in, with a note saying where, and says so", async () => {
    const { bridge, sent } = fakeBridge();
    answer = { ok: "Approved." };
    await expect(approveFromNotification({ approvalId: id, title: "Approval needed: Send 12 emails" }, bridge)).resolves.toBe("Approved: Send 12 emails");
    expect(decided).toEqual([{ id, decision: "approve", note: "Approved from a Mac notification" }]);
    expect(sent).toContainEqual({ plugin: "Notify", method: "show", options: { title: "Approved", body: "Send 12 emails", link: "/app" } });
  });

  it("says why when it can't (a Member, or already decided), and ignores anything that isn't an approval", async () => {
    const { bridge, sent } = fakeBridge();
    answer = { error: "Only an Owner or Admin can approve. Ask one of them to approve it." };
    await approveFromNotification({ approvalId: id, title: "Publish the page" }, bridge);
    expect(sent[0]).toMatchObject({ options: { title: "Not approved", body: "Publish the page: Only an Owner or Admin can approve. Ask one of them to approve it." } });
    await expect(approveFromNotification({ approvalId: "nope" }, bridge)).resolves.toBeNull();
    expect(decided).toHaveLength(1);
  });
});
