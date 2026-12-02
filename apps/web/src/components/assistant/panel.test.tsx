// @vitest-environment jsdom
// The assistant's panel and launcher in the window: ⌘J and Escape, the
// confirmation card (Confirm runs, Cancel doesn't, nothing native), the undo
// link, the progress bar with what's happening, suggestions for the page, the
// cost line, history with its own clear confirmation, and screen-reader roles.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, useState } from "react";
import { z } from "zod";
import type { StepAnswer, ToolCallWire } from "@climbos/plan/assistant";

let pathname = "/app/acme/leads/companies";
const push = vi.fn();
vi.mock("next/navigation", () => ({ usePathname: () => pathname, useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));

// The real loop and registry with a scripted model and two tools; only the workspace lookup and Supabase are left out.
import { AssistantSession, type SessionSnapshot, type StepTransport } from "@/lib/assistant/loop";
import { contextFromRoute, suggestionsFor } from "@/lib/assistant/page-context";
import { defineTool, registry, type ToolCtx } from "@/lib/assistant/registry";
import type { AssistantState } from "./use-assistant";

const ran: string[] = [];
let turns: { text?: string; calls?: ToolCallWire[] }[] = [];
let gate: Promise<void> | null = null;
const transport: StepTransport = {
  async step(_ws, _req, onText): Promise<StepAnswer> {
    if (gate) await gate;
    const t = turns.shift() ?? { text: "Done." };
    if (t.text) onText(t.text);
    return { ok: true, runId: "r", result: { text: t.text ?? "", toolCalls: t.calls ?? [], finishReason: "stop", usage: { inputTokens: 1000, outputTokens: 100 }, costUsd: 0.0012, provider: "anthropic", model: "claude-haiku-5-5" } };
  },
};
const reg = registry([
  defineTool({
    name: "merge_duplicates",
    description: "merge",
    input: z.object({ ids: z.array(z.string()) }),
    role: "member",
    confirm: "delete_merge",
    kind: "act",
    describe: (i) => ({ title: `Merge ${i.ids.length} companies into one`, lines: ["Keep: Acme Dental"], irreversible: true, confirmLabel: "Merge" }),
    async run() {
      ran.push("merge");
      return { ok: true, summary: "Merged 2 companies into one." };
    },
  }),
  defineTool({
    name: "add_to_list",
    description: "list",
    input: z.object({ name: z.string() }),
    role: "member",
    confirm: "none",
    kind: "act",
    async run(i) {
      ran.push("list");
      return { ok: true, summary: `Added 3 companies to "${i.name}".`, link: { href: "/app/acme/leads/lists/1", label: "Open the list" }, undo: { label: `Take them out of "${i.name}"`, run: async () => ({ ok: true as const, summary: "Took 3 companies out." }) } };
    },
  }),
]);

vi.mock("./use-assistant", () => ({
  useAssistant: (): AssistantState => {
    const [session] = useState(
      () =>
        new AssistantSession({
          registry: reg,
          transport,
          context: () => ({ slug: "acme", workspaceId: "ws", role: "member", userId: "u", supabase: {} as never, desktop: false, navigate: push, page: contextFromRoute(pathname), progress: () => undefined }) as ToolCtx,
        }),
    );
    const [snap, setSnap] = useState<SessionSnapshot | null>(null);
    useEffect(() => session.subscribe(setSnap), [session]);
    const page = contextFromRoute(pathname);
    return {
      ready: Boolean(snap),
      error: null,
      role: "member",
      snapshot: snap,
      page,
      suggestions: suggestionsFor(page),
      send: (t) => void session.send(t),
      decide: (ok) => void session.decide(ok),
      undo: () => void session.undoLast(),
      stop: () => session.stop(),
      newChat: () => undefined,
      history: { list: [{ id: "c1", title: "Austin dentists", cost_usd: 0.003, updated_at: "2026-12-01T10:00:00Z", workspace_id: "ws" }], load: () => undefined, open: () => undefined, clear: vi.fn(async () => 1) },
    };
  },
}));

import AssistantPanel from "./panel";
import { AssistantLauncher, isAssistantShortcut } from "./launcher";

const confirmSpy = vi.fn(() => true);
beforeEach(() => {
  pathname = "/app/acme/leads/companies";
  ran.length = 0;
  turns = [];
  gate = null;
  window.confirm = confirmSpy;
  window.alert = vi.fn();
  Element.prototype.scrollTo = () => undefined;
});
afterEach(() => cleanup());

const type = (text: string) => {
  const box = screen.getByLabelText("Message the assistant");
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter" });
};

describe("AssistantPanel", () => {
  it("is a labelled dialog with a conversation log, suggestions for the page and a focused message box", async () => {
    render(<AssistantPanel slug="acme" mode="float" onClose={() => undefined} />);
    const dialog = await screen.findByRole("dialog", { name: "climbOS assistant" });
    expect(dialog).toBeTruthy();
    expect(screen.getByRole("log", { name: "Conversation" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Suggested for this page" }).textContent).toContain("Show my hottest companies this week");
    expect(document.activeElement).toBe(screen.getByLabelText("Message the assistant"));
  });

  it("streams an answer and shows the conversation's cloud cost", async () => {
    turns = [{ text: "Acme Dental is your hottest lead." }];
    render(<AssistantPanel slug="acme" mode="float" />);
    await screen.findByRole("log");
    type("Who's hot?");
    expect(await screen.findByText("Acme Dental is your hottest lead.")).toBeTruthy();
    expect(screen.getByText("Cloud AI for this conversation: $0.0012")).toBeTruthy();
  });

  it("shows a card for a merge; Cancel runs nothing, and no native dialog is used", async () => {
    turns = [{ calls: [{ id: "c1", name: "merge_duplicates", input: { ids: ["a", "b"] } }] }, { text: "OK, left them." }];
    render(<AssistantPanel slug="acme" mode="float" />);
    await screen.findByRole("log");
    type("merge the two Acmes");
    const card = await screen.findByRole("group", { name: "Merge 2 companies into one" });
    expect(card.textContent).toContain("This deletes or merges records");
    expect(card.textContent).toContain("This can’t be undone.");
    // The confirm button takes focus, for the keyboard.
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Merge"));
    // The message box waits for the card.
    expect((screen.getByLabelText("Message the assistant") as HTMLTextAreaElement).placeholder).toBe("Answer the card above first");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findByText("OK, left them.");
    expect(ran).toEqual([]);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("Confirm runs the merge", async () => {
    turns = [{ calls: [{ id: "c1", name: "merge_duplicates", input: { ids: ["a", "b"] } }] }, { text: "Merged." }];
    render(<AssistantPanel slug="acme" mode="float" />);
    await screen.findByRole("log");
    type("merge the two Acmes");
    fireEvent.click(await screen.findByRole("button", { name: "Merge" }));
    await screen.findByText("Merged.");
    expect(ran).toEqual(["merge"]);
    expect(screen.getByText("Confirmed")).toBeTruthy();
  });

  it("offers Undo for an undoable action, with a link to what changed", async () => {
    turns = [{ calls: [{ id: "c1", name: "add_to_list", input: { name: "Austin dentists" } }] }, { text: "Added them." }];
    render(<AssistantPanel slug="acme" mode="float" />);
    await screen.findByRole("log");
    type("add these to Austin dentists");
    await screen.findByText("Added them.");
    expect(screen.getByRole("link", { name: "Open the list" }).getAttribute("href")).toBe("/app/acme/leads/lists/1");
    fireEvent.click(screen.getByRole("button", { name: 'Undo: Take them out of "Austin dentists"' }));
    expect(await screen.findByText("Took 3 companies out.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Undo:/ })).toBeNull();
  });

  it("shows a progress bar with what is happening while it thinks, and a Stop button", async () => {
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    render(<AssistantPanel slug="acme" mode="float" />);
    await screen.findByRole("log");
    type("hello");
    expect(await screen.findByRole("progressbar", { name: "Thinking" })).toBeTruthy();
    expect(screen.getByText("Asking the cloud model (the cheapest one available)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    await act(async () => open());
    await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull());
  });

  it("history: only the person's own, cleared after its own in-app confirmation", async () => {
    render(<AssistantPanel slug="acme" mode="float" />);
    await screen.findByRole("log");
    fireEvent.click(screen.getByRole("button", { name: "Your earlier conversations" }));
    expect(screen.getByText("Only you can see these. They sync to your own Macs.")).toBeTruthy();
    expect(screen.getByText("Austin dentists")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear history" }));
    expect(screen.getByRole("group", { name: "Clear your history" })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Clear history" })[0]!);
    expect(await screen.findByText("Your history is cleared.")).toBeTruthy();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("Escape closes the floating panel", async () => {
    const onClose = vi.fn();
    render(<AssistantPanel slug="acme" mode="float" onClose={onClose} />);
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("full size is a region, not a dialog, without close or expand", async () => {
    render(<AssistantPanel slug="acme" mode="full" />);
    expect(await screen.findByRole("region", { name: "climbOS assistant" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Close the assistant/ })).toBeNull();
  });
});

describe("AssistantLauncher", () => {
  it("is one button until opened; ⌘J opens and closes it; Escape closes it and focus goes back", async () => {
    render(<AssistantLauncher />);
    const button = screen.getByRole("button", { name: "Open the climbOS assistant (⌘J)" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "j", metaKey: true });
    expect(await screen.findByRole("dialog", { name: "climbOS assistant" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "j", metaKey: true });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Open the climbOS assistant (⌘J)" }));
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Open the climbOS assistant (⌘J)"));
    void button;
  });

  it("isn't shown on Ask climbOS, where the assistant is full size", () => {
    pathname = "/app/acme/ask";
    render(<AssistantLauncher />);
    expect(screen.queryByRole("button", { name: /Open the climbOS assistant/ })).toBeNull();
  });

  it("knows the shortcut", () => {
    expect(isAssistantShortcut({ key: "j", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false })).toBe(true);
    expect(isAssistantShortcut({ key: "J", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false })).toBe(true);
    expect(isAssistantShortcut({ key: "j", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false })).toBe(false);
    expect(isAssistantShortcut({ key: "j", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true })).toBe(false);
  });
});
