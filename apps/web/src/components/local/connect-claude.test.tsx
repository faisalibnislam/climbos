// @vitest-environment jsdom
// Connect Claude (G37): Settings shows your own connections and makes one (snippets shown once); when Claude is off
// there is no button; Admin shows the workspace switch and everyone's connections, revoke asks first. Fixture values only.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ engineApi: vi.fn() }));
vi.mock("@/desktop/data/engine", () => engine);

import { ConfirmProvider } from "@/components/ui/confirm";
import { ConnectClaudeAdmin, ConnectClaudeSettings, type McpConnection, type McpView } from "./connect-claude";

afterEach(() => {
  cleanup();
  engine.engineApi.mockReset();
});

const mineConn: McpConnection = { id: "11111111-1111-1111-1111-111111111111", name: "Claude", prefix: "cmcp_abcd", user_id: "u1", user_email: "owner@acme.test", created_at: "2026-12-01T10:00:00Z", last_used_at: null };
const theirs: McpConnection = { ...mineConn, id: "22222222-2222-2222-2222-222222222222", name: "Claude Code", user_id: "u2", user_email: "member@acme.test" };
const on: McpView = { enabled: true, canManage: true, mine: [], others: [], running: true };

const wrap = (ui: React.ReactNode) => render(<ConfirmProvider>{ui}</ConfirmProvider>);

describe("Connect Claude settings", () => {
  it("makes a connection and shows both snippets once", async () => {
    engine.engineApi.mockResolvedValueOnce(on).mockResolvedValueOnce({
      id: mineConn.id,
      token: "cmcp_fixture",
      desktopConfig: '{"mcpServers":{"climbos":{}}}',
      codeCommand: "claude mcp add climbos -- climbOS mcp",
      view: { ...on, mine: [mineConn] },
    });
    wrap(<ConnectClaudeSettings slug="acme" />);
    fireEvent.click(await screen.findByRole("button", { name: "Make a connection" }));
    await screen.findByText("Your connection is ready");
    expect(engine.engineApi).toHaveBeenCalledWith("/__climbos/mcp/view", { slug: "acme" });
    expect(engine.engineApi).toHaveBeenCalledWith("/__climbos/mcp/create", { slug: "acme", name: "Claude" });
    expect(screen.getByText("claude mcp add climbos -- climbOS mcp")).toBeTruthy();
    expect(screen.getByText('{"mcpServers":{"climbos":{}}}')).toBeTruthy();
    expect(screen.getByText("cmcp_abcd…")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText("claude mcp add climbos -- climbOS mcp")).toBeNull();
  });

  it("has no button while Claude is off for the workspace", async () => {
    engine.engineApi.mockResolvedValueOnce({ ...on, enabled: false, canManage: false });
    wrap(<ConnectClaudeSettings slug="acme" />);
    await screen.findByText("An Owner or Admin turns it on for this workspace first.");
    expect(screen.queryByRole("button", { name: "Make a connection" })).toBeNull();
  });

  it("shows the engine's message when loading fails", async () => {
    engine.engineApi.mockRejectedValueOnce(new Error("Workspace not found."));
    wrap(<ConnectClaudeSettings slug="nope" />);
    expect((await screen.findByRole("alert")).textContent).toBe("Workspace not found.");
  });
});

describe("Connect Claude admin", () => {
  it("lists everyone's connections and revokes after asking", async () => {
    engine.engineApi.mockResolvedValueOnce({ ...on, mine: [mineConn], others: [theirs] }).mockResolvedValueOnce({ ...on, mine: [mineConn] });
    wrap(<ConnectClaudeAdmin workspaceId="ws-1" />);
    await screen.findByText(/member@acme\.test/);
    expect(screen.getByText(/owner@acme\.test/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Revoke" })[1]);
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Revoke")!);
    await waitFor(() => expect(engine.engineApi).toHaveBeenCalledWith("/__climbos/mcp/revoke", { workspaceId: "ws-1", id: theirs.id }));
    await waitFor(() => expect(screen.queryByText(/member@acme\.test/)).toBeNull());
  });

  it("only an Owner or Admin can flip the switch", async () => {
    engine.engineApi.mockResolvedValueOnce({ ...on, canManage: false });
    wrap(<ConnectClaudeAdmin workspaceId="ws-1" />);
    await screen.findByText("Only an Owner or Admin can change this.");
    const sw = screen.getByRole("switch");
    expect(sw.getAttribute("aria-disabled") === "true" || sw.hasAttribute("data-disabled")).toBe(true);
  });
});
