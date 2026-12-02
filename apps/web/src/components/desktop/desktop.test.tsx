// @vitest-environment jsdom
// climbOS for Mac's interface pieces with a fake bridge: Quick Add (add a company or a note, search and open, Escape,
// the panel's height, progress only after half a second), Share and drag-out, and Settings' Quick Add shortcut.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/components/ui";
import type { DesktopBridge } from "@/lib/desktop/bridge";
import { acceleratorOf, MacAppSettings, shortcutLabel } from "./mac-settings";
import { linkFor, QuickAdd, type QuickAddActions } from "./quick-add";
import { dragOut, FileChip, ShareButton } from "./share";

type Sent = { plugin: string; method: string; options: Record<string, unknown> };

function fakeBridge(answers: Record<string, unknown> = {}, caps = ["share", "dragOut", "quickAdd"]) {
  const sent: Sent[] = [];
  const listeners = new Map<string, (d: unknown) => void>();
  const call = async (plugin: string, method: string, options: Record<string, unknown> = {}) => {
    sent.push({ plugin, method, options });
    return (answers[`${plugin}.${method}`] ?? {}) as never;
  };
  const bridge: DesktopBridge = {
    available: true,
    boot: { platform: "mac", version: "1.5.0", capabilities: caps, window: "main" },
    has: (c) => caps.includes(c),
    call,
    quietly: (p, m, o) => call(p, m, o).catch(() => null),
    on: (p, e, l) => {
      listeners.set(`${p}.${e}`, l);
      return () => listeners.delete(`${p}.${e}`);
    },
  };
  return { bridge, sent, emit: (k: string, d: unknown) => listeners.get(k)?.(d) };
}

function actions(over: Partial<QuickAddActions> = {}): QuickAddActions & { calls: [string, Record<string, string>][] } {
  const calls: [string, Record<string, string>][] = [];
  const rec = (name: string) => async (fd: FormData) => {
    calls.push([name, Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)]))]);
    return name === "addCompany" ? { ok: "Added Acme", link: "/app/fixture-co/leads/companies/c1" } : { ok: "Note added." };
  };
  return {
    calls,
    addCompany: rec("addCompany"),
    addPerson: rec("addPerson"),
    addNote: rec("addNote"),
    search: async (_slug, q) => (q.toLowerCase().startsWith("ac") ? [{ kind: "company", id: "c1", name: "Acme", detail: "acme.com", companyId: "c1" }, { kind: "person", id: "p1", name: "Ada Lovelace", detail: "CTO", companyId: "c1" }] : []),
    ...over,
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Quick Add", () => {
  it("adds a company to the workspace on screen and offers to open it", async () => {
    const { bridge, sent } = fakeBridge();
    const a = actions();
    render(<UIProvider><QuickAdd initialSlug="fixture-co" actions={a} bridge={bridge} /></UIProvider>);
    fireEvent.change(screen.getByLabelText("Company name"), { target: { value: "Acme" } });
    fireEvent.change(screen.getByLabelText("Website"), { target: { value: "acme.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await screen.findByText("Added Acme");
    expect(a.calls).toEqual([["addCompany", { name: "Acme", website: "acme.com", slug: "fixture-co" }]]);
    fireEvent.click(screen.getByRole("button", { name: "Open in climbOS" }));
    expect(sent).toContainEqual({ plugin: "QuickAdd", method: "openInMain", options: { path: "/app/fixture-co/leads/companies/c1" } });
  });

  it("adds a note to a company found by name, and asks for the company first", async () => {
    const { bridge } = fakeBridge();
    const a = actions();
    render(<UIProvider><QuickAdd initialSlug="fixture-co" initialMode="note" actions={a} bridge={bridge} /></UIProvider>);
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Met at the fair" } });
    fireEvent.submit(screen.getByLabelText("Note").closest("form")!);
    await screen.findByText("Choose the company first.");
    fireEvent.change(screen.getByLabelText("Company"), { target: { value: "Acme" } });
    fireEvent.click(await screen.findByRole("button", { name: /Acme/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    await screen.findByText("Note added.");
    expect(a.calls).toEqual([["addNote", { note: "Met at the fair", slug: "fixture-co", company_id: "c1" }]]);
  });

  it("searches as you type and opens the first result on Return", async () => {
    const { bridge, sent } = fakeBridge();
    render(<UIProvider><QuickAdd initialSlug="fixture-co" initialMode="search" actions={actions()} bridge={bridge} /></UIProvider>);
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "ac" } });
    await screen.findByText("Ada Lovelace");
    fireEvent.submit(screen.getByLabelText("Search").closest("form")!);
    expect(sent).toContainEqual({ plugin: "QuickAdd", method: "openInMain", options: { path: "/app/fixture-co/leads/companies/c1" } });
    expect(linkFor("fixture-co", { kind: "person", id: "p1", name: "Ada", detail: "", companyId: "c1" })).toBe("/app/fixture-co/leads/companies/c1?person=p1");
  });

  it("closes on Escape, keeping what's half typed, and follows the app to another workspace and tab", async () => {
    const { bridge, sent, emit } = fakeBridge();
    render(<UIProvider><QuickAdd initialSlug="fixture-co" actions={actions()} bridge={bridge} /></UIProvider>);
    fireEvent.input(screen.getByLabelText("Company name"), { target: { value: "Half" } });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(sent).toContainEqual({ plugin: "QuickAdd", method: "close", options: { keep: true } });
    act(() => emit("QuickAdd.shown", { workspace: "beta", mode: "search" }));
    expect(screen.getByText("In beta")).toBeTruthy();
    expect(screen.getByLabelText("Search")).toBeTruthy();
  });

  it("shows what's happening only when adding takes over half a second", async () => {
    vi.useFakeTimers();
    const { bridge } = fakeBridge();
    let finish: (v: { ok: string }) => void = () => {};
    const a = actions({ addCompany: () => new Promise((r) => (finish = r)) });
    render(<UIProvider><QuickAdd initialSlug="fixture-co" actions={a} bridge={bridge} /></UIProvider>);
    fireEvent.change(screen.getByLabelText("Company name"), { target: { value: "Slow Co" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.queryByRole("progressbar", { name: "Adding the company" })).toBeNull();
    await act(async () => vi.advanceTimersByTime(600));
    expect(screen.getByRole("progressbar", { name: "Adding the company" })).toBeTruthy();
    await act(async () => finish({ ok: "Added Slow Co" }));
    expect(screen.queryByRole("progressbar", { name: "Adding the company" })).toBeNull();
  });
});

describe("Share and drag-out", () => {
  it("shows the Mac's Share menu under the button, and nothing without the feature", async () => {
    const { bridge, sent } = fakeBridge();
    render(<ShareButton text="Acme" url="https://acme.com" bridge={bridge} />);
    const button = screen.getByRole("button", { name: "Share…" });
    expect(button.hasAttribute("data-share-target")).toBe(true);
    fireEvent.click(button);
    await waitFor(() => expect(sent[0]).toMatchObject({ plugin: "Share", method: "show", options: { text: "Acme", url: "https://acme.com" } }));
    expect(sent[0]!.options.rect).toHaveLength(4);
    cleanup();
    render(<ShareButton text="Acme" bridge={fakeBridge({}, []).bridge} />);
    expect(screen.queryByRole("button", { name: "Share…" })).toBeNull();
  });

  it("drags an export out while the page builds it", async () => {
    const { bridge, sent } = fakeBridge({ "Share.dragFile": { started: true, token: "d1x1" } });
    await expect(dragOut("acme-companies.csv", async () => "name\nAcme\n", bridge)).resolves.toBe(true);
    expect(sent).toEqual([
      { plugin: "Share", method: "dragFile", options: { name: "acme-companies.csv" } },
      { plugin: "Share", method: "provide", options: { token: "d1x1", fileText: "name\nAcme\n" } },
    ]);
    render(<FileChip name="acme-companies.csv" build={async () => "x"} bridge={bridge} />);
    expect(screen.getByText("acme-companies.csv").closest("[draggable]")?.getAttribute("draggable")).toBe("true");
  });
});

describe("Settings › Quick Add shortcut", () => {
  it("writes shortcuts as the Mac does and reads key presses by the physical key", () => {
    expect(shortcutLabel("Alt+Shift+Space")).toBe("⌥⇧Space");
    expect(shortcutLabel("Ctrl+Cmd+K")).toBe("⌃⌘K");
    expect(shortcutLabel("")).toBe("None");
    expect(acceleratorOf({ key: "å", code: "KeyA", metaKey: false, altKey: true, ctrlKey: false, shiftKey: true })).toBe("Alt+Shift+A");
    expect(acceleratorOf({ key: " ", code: "Space", metaKey: false, altKey: true, ctrlKey: false, shiftKey: false })).toBe("Alt+Space");
    expect(acceleratorOf({ key: "k", code: "KeyK", metaKey: false, altKey: false, ctrlKey: false, shiftKey: true })).toBeNull();
    expect(acceleratorOf({ key: "Shift", code: "ShiftLeft", metaKey: false, altKey: true, ctrlKey: false, shiftKey: true })).toBeNull();
  });

  it("records a new shortcut, pausing the old one meanwhile, and says when another app has it", async () => {
    const { bridge, sent } = fakeBridge({
      "QuickAdd.getShortcut": { shortcut: "Alt+Shift+Space", error: null, default: "Alt+Shift+Space" },
      "QuickAdd.setShortcut": { shortcut: "Ctrl+Alt+K", error: "Another app is already using this shortcut. Choose a different one." },
    });
    render(<MacAppSettings bridge={bridge} />);
    fireEvent.click(await screen.findByRole("button", { name: "⌥⇧Space" }));
    await waitFor(() => expect(sent).toContainEqual({ plugin: "QuickAdd", method: "pauseShortcut", options: { paused: true } }));
    fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true, altKey: true });
    await screen.findByRole("alert");
    expect(sent).toContainEqual({ plugin: "QuickAdd", method: "setShortcut", options: { shortcut: "Ctrl+Alt+K" } });
    expect(sent).toContainEqual({ plugin: "QuickAdd", method: "pauseShortcut", options: { paused: false } });
  });
});
