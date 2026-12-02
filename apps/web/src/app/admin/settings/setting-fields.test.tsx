// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ saveSetting: vi.fn(), saveAllSendingLimits: vi.fn() }));
vi.mock("@/app/admin-actions", () => actions);

import { ConfirmProvider } from "@/components/ui/confirm";
import { AddSettingForm, AdvancedSettings, BooleanSetting, EmailListSetting, JsonSetting, NumberSetting, SendingLimitsCard } from "./setting-fields";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
beforeEach(() => {
  actions.saveSetting.mockReset().mockResolvedValue({ ok: "Setting saved." });
  actions.saveAllSendingLimits.mockReset().mockResolvedValue({ ok: "Limits saved." });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const sent = (call: unknown[]) => {
  const fd = call[1] as FormData;
  return { key: fd.get("key"), value: fd.get("value") };
};
const withDialog = (ui: React.ReactNode) => render(<ConfirmProvider>{ui}</ConfirmProvider>);

describe("Admin › Settings autosave", () => {
  it("saves a number after a pause in typing, with no Save button, and says Saved", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<NumberSetting settingKey="web_search_monthly_cap" value={300} label="Web searches a month" />);
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
    const input = screen.getByLabelText("Web searches a month") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "320" } });
    expect(screen.getByText("Saving…")).toBeTruthy();
    expect(actions.saveSetting).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(900));
    await waitFor(() => expect(actions.saveSetting).toHaveBeenCalledTimes(1));
    expect(sent(actions.saveSetting.mock.calls[0]!)).toEqual({ key: "web_search_monthly_cap", value: "320" });
    await waitFor(() => expect(screen.getByText("Saved")).toBeTruthy());
  });

  it("saves on blur without waiting", async () => {
    render(<NumberSetting settingKey="web_search_monthly_cap" value={300} label="Web searches a month" />);
    const input = screen.getByLabelText("Web searches a month");
    fireEvent.change(input, { target: { value: "310" } });
    fireEvent.blur(input);
    await waitFor(() => expect(actions.saveSetting).toHaveBeenCalledTimes(1));
  });

  it("shows Couldn't save with Retry, and Retry sends it again", async () => {
    actions.saveSetting.mockResolvedValueOnce({ error: "That didn't work. Please try again." });
    const user = userEvent.setup();
    render(<NumberSetting settingKey="web_search_monthly_cap" value={300} label="Web searches a month" />);
    const input = screen.getByLabelText("Web searches a month");
    fireEvent.change(input, { target: { value: "305" } });
    fireEvent.blur(input);
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("alert").textContent).toContain("That didn't work");
    await user.click(retry);
    await waitFor(() => expect(actions.saveSetting).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText("Saved")).toBeTruthy());
  });

  it("saves a switch at once, and asks first when the setting says so", async () => {
    const user = userEvent.setup();
    withDialog(<BooleanSetting settingKey="outreach_managed_enabled" value={false} label="Managed outreach sending" confirmOn={{ title: "Turn on managed outreach sending?", confirmLabel: "Turn on" }} />);
    await user.click(screen.getByRole("switch", { name: "Managed outreach sending" }));
    expect(await screen.findByText("Turn on managed outreach sending?")).toBeTruthy();
    expect(actions.saveSetting).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(actions.saveSetting).toHaveBeenCalledTimes(1));
    expect(sent(actions.saveSetting.mock.calls[0]!)).toEqual({ key: "outreach_managed_enabled", value: "true" });
  });

  it("saves the email list on each add and remove", async () => {
    const user = userEvent.setup();
    render(<EmailListSetting settingKey="bootstrap_admin_emails" value={["a@x.com"]} />);
    await user.type(screen.getByLabelText("Add an email"), "B@Y.com{Enter}");
    await waitFor(() => expect(actions.saveSetting).toHaveBeenCalledTimes(1));
    expect(sent(actions.saveSetting.mock.calls[0]!).value).toBe(JSON.stringify(["a@x.com", "b@y.com"]));
    await user.click(screen.getByRole("button", { name: "Remove a@x.com" }));
    await waitFor(() => expect(actions.saveSetting).toHaveBeenCalledTimes(2));
    expect(sent(actions.saveSetting.mock.calls[1]!).value).toBe(JSON.stringify(["b@y.com"]));
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
  });

  it("keeps JSON that doesn't parse and explains, then saves once it does", async () => {
    render(<JsonSetting settingKey="outreach_dnsbl_lists" value={[1]} />);
    const box = screen.getByLabelText("Value (JSON)");
    fireEvent.change(box, { target: { value: "[1," } });
    fireEvent.blur(box);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Not valid JSON/);
    expect(actions.saveSetting).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "[1, 2]" } });
    fireEvent.blur(box);
    await waitFor(() => expect(actions.saveSetting).toHaveBeenCalledTimes(1));
    expect(sent(actions.saveSetting.mock.calls[0]!)).toEqual({ key: "outreach_dnsbl_lists", value: "[1, 2]" });
  });

  it("saves the sending limits together, and never sends a default above the maximum", async () => {
    render(<SendingLimitsCard limits={{ journeyDailyCap: 50, outreachDailyDefault: 10, outreachDailyMax: 20, quiet: { start: 21, end: 8 } }} />);
    const start = screen.getByLabelText("Outreach to start");
    fireEvent.change(start, { target: { value: "30" } });
    fireEvent.blur(start);
    expect((await screen.findByRole("alert")).textContent).toContain("can't be more than the maximum");
    expect(actions.saveAllSendingLimits).not.toHaveBeenCalled();
    fireEvent.change(start, { target: { value: "15" } });
    fireEvent.blur(start);
    await waitFor(() => expect(actions.saveAllSendingLimits).toHaveBeenCalledTimes(1));
    const fd = actions.saveAllSendingLimits.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(fd)).toEqual({ journey_daily_cap: "50", outreach_daily_default: "15", outreach_daily_max: "20", quiet_start: "21", quiet_end: "8" });
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
  });

  it("asks in the app's dialog before Add a setting replaces an existing key", async () => {
    const user = userEvent.setup();
    withDialog(<AddSettingForm existing={["data_backups_keep"]} />);
    await user.type(screen.getByPlaceholderText("max_seats_per_plan"), "data_backups_keep");
    await user.type(screen.getByPlaceholderText('{"pro": 10}'), "14");
    await user.click(screen.getByRole("button", { name: "Add setting" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Replace data_backups_keep?");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(actions.saveSetting).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Add setting" }));
    await user.click(await screen.findByRole("button", { name: "Replace" }));
    await waitFor(() => expect(actions.saveSetting).toHaveBeenCalledTimes(1));
    expect(sent(actions.saveSetting.mock.calls[0]!)).toEqual({ key: "data_backups_keep", value: "14" });
  });
});

describe("Admin › Settings › Advanced", () => {
  it("is closed until opened, with the app's disclosure (no <details>)", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <AdvancedSettings>
        <p>raw key list</p>
      </AdvancedSettings>,
    );
    expect(container.querySelector("details")).toBeNull();
    const toggle = screen.getByRole("button", { name: /Advanced \(raw settings\)/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByText("raw key list").closest("[hidden]")).not.toBeNull();
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("raw key list").closest("[hidden]")).toBeNull();
  });

  it("shows a switch changed elsewhere (the assistant's toggle_data_source, or its Undo) after the page reloads", () => {
    // docs/action-results.md: the switch kept the value it opened with until a reload.
    const { rerender } = withDialog(<BooleanSetting settingKey="free_sources_gdelt" value={true} label="GDELT on" />);
    expect(screen.getByRole("switch", { name: "GDELT on" }).getAttribute("aria-checked")).toBe("true");
    rerender(
      <ConfirmProvider>
        <BooleanSetting settingKey="free_sources_gdelt" value={false} label="GDELT on" />
      </ConfirmProvider>,
    );
    expect(screen.getByRole("switch", { name: "GDELT on" }).getAttribute("aria-checked")).toBe("false");
    expect(actions.saveSetting).not.toHaveBeenCalled();
  });
});
