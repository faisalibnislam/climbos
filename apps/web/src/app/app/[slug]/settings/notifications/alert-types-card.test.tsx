// @vitest-environment jsdom
// Settings › Notifications › Alert types: one box per type and channel, ticked unless the person turned
// it off; types the workspace has off, and channels turned off above, can't be ticked; each box saves
// on its own. Fixture values only.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ setMyAlertType: vi.fn(async () => ({ ok: true as const })) }));
vi.mock("@/app/user-settings-actions", () => actions);

import { AlertTypesCard } from "./alert-types-card";

afterEach(() => {
  cleanup();
  actions.setMyAlertType.mockClear();
});

const types = [
  { type: "funding" as const, on: true },
  { type: "job_post" as const, on: true },
  { type: "tender" as const, on: false },
];

describe("alert types", () => {
  it("shows each person's choices within the workspace's types and saves a change", async () => {
    render(<AlertTypesCard types={types} initial={{ in_app: ["job_post"], mac: [], digest: [] }} channelsOn={{ in_app: true, mac: true, digest: false }} desktop />);
    const box = (name: string) => screen.getByRole("checkbox", { name });
    expect(box("Funding: In the app").getAttribute("aria-checked")).toBe("true");
    expect(box("Relevant job post: In the app").getAttribute("aria-checked")).toBe("false");
    // Off for the workspace: unticked and locked.
    expect(box("New tender match: Mac").getAttribute("aria-checked")).toBe("false");
    expect(box("New tender match: Mac").hasAttribute("data-disabled")).toBe(true);
    expect(screen.getByText(/Off for this workspace/)).toBeTruthy();
    // The digest is off above: its boxes are locked.
    expect(box("Funding: Digest").hasAttribute("data-disabled")).toBe(true);
    fireEvent.click(box("Funding: Mac"));
    await waitFor(() => expect(actions.setMyAlertType).toHaveBeenCalledWith("mac", "funding", false));
  });

  it("the web app has no Mac column", () => {
    render(<AlertTypesCard types={types} initial={{ in_app: [], mac: [], digest: [] }} channelsOn={{ in_app: true, mac: true, digest: true }} desktop={false} />);
    expect(screen.queryByRole("checkbox", { name: "Funding: Mac" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Funding: Digest" })).toBeTruthy();
  });
});
