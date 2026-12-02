// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

// Admin › Directory › Settings › Working space for big imports (Mac app), and the import dialog's space check,
// against fixtures for the engine's calls.

const calls: { name: string; args: Record<string, unknown> }[] = [];
let answer: Record<string, unknown> = {};
vi.mock("./local-file", () => ({
  localRpc: async (name: string, args: Record<string, unknown> = {}) => {
    calls.push({ name, args });
    return answer[name];
  },
  sizeLabel: (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${(b / 1e6).toFixed(1)} MB`),
}));

const { WorkingSpace } = await import("./working-space");
const { SpaceCheck } = await import("./space-check");

afterEach(() => {
  cleanup();
  calls.length = 0;
});

const mac = { path: null, available: false, free: null, note: null, mac_path: "/Users/o/Library/Application Support/x/directory", mac_free: 91e9, floor: 10e9 };

describe("Working space for big imports", () => {
  it("shows this Mac with its free space, and Choose folder opens the folder chooser", async () => {
    answer = { climbos_directory_working_space: mac, climbos_directory_set_working_space: { ...mac, path: "/Volumes/Corsair/climbOS", available: true, free: 388e9 } };
    render(<WorkingSpace />);
    expect(await screen.findByText("This Mac")).toBeTruthy();
    expect(screen.getByText("91.0 GB free")).toBeTruthy();
    expect(screen.getByText(/except its last 10\.0 GB/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    expect(await screen.findByText("/Volumes/Corsair/climbOS")).toBeTruthy();
    expect(screen.getByText("388.0 GB free")).toBeTruthy();
    expect(calls.at(-1)).toEqual({ name: "climbos_directory_set_working_space", args: { pick: true } });
    expect(screen.getByRole("button", { name: "Change" })).toBeTruthy();
  });

  it("says when the drive isn't there, and Reset goes back to the Mac", async () => {
    answer = { climbos_directory_set_working_space: mac };
    render(<WorkingSpace initial={{ ...mac, path: "/Volumes/Gone", available: false, note: "The working space /Volumes/Gone isn't there (is the drive plugged in?). Big imports work on this Mac until it's back." }} />);
    expect(screen.getByText("Not available now")).toBeTruthy();
    expect(screen.getByText(/isn't there \(is the drive plugged in\?\)/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(await screen.findByText("This Mac")).toBeTruthy();
    expect(calls.at(-1)).toEqual({ name: "climbos_directory_set_working_space", args: { reset: true } });
  });
});

describe("the import dialog's space check", () => {
  const base = { bytes: 20.8e9, rows: 93e6, huge: true, final_bytes: 9e9, temp_bytes: 9e9, temp_on: "mac" as const, working_space: null, mac_free: 15e9, temp_free: 15e9, floor: 10e9 };
  it("warns when the disks look short, and says a very large file's rows aren't kept", () => {
    render(<SpaceCheck space={{ ...base, short: true, message: "About 9.4 GB more on this Mac. This file is very large: climbOS won't keep a separate copy of its original rows. You can still start it." }} />);
    expect(screen.getByRole("alert").textContent).toMatch(/won't keep a separate copy of its original rows/);
  });
  it("is quiet when there's room, and absent without a check", () => {
    const { container } = render(<SpaceCheck space={null} />);
    expect(container.textContent).toBe("");
    render(<SpaceCheck space={{ ...base, huge: false, short: false, message: "About 1.0 GB more on this Mac when done." }} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(/About 1\.0 GB more/)).toBeTruthy();
  });
});
