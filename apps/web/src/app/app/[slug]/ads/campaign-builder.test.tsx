// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/confirm";
import type { AccountOption, CampaignInput } from "@/lib/ads";

const saveCampaign = vi.hoisted(() => vi.fn());
vi.mock("@/app/ads-actions", () => ({ saveCampaign }));

import { CampaignBuilder } from "./campaign-builder";

beforeAll(() => {
  // jsdom lacks a few browser APIs the popups use for positioning and animation.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function () {};
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
beforeEach(() => saveCampaign.mockReset());
afterEach(cleanup);

const accounts: AccountOption[] = [{ id: "11111111-1111-4111-8111-111111111111", platform: "meta", name: "Main", currency: "GBP", external_account_id: "123", status: "active" }];

const initial: CampaignInput = {
  id: "22222222-2222-4222-8222-222222222222",
  adAccountId: accounts[0]!.id,
  name: "Spring sale",
  objective: "traffic",
  audience: { countries: ["GB"], ageMin: 18, ageMax: 65, keywords: [] },
  creatives: [{ headlines: ["Oak tables"], descriptions: [], primaryTexts: ["Solid oak"], callToAction: "LEARN_MORE" }],
  landingUrl: "https://example.com",
  urlTags: "",
  dailyBudgetMinor: 2000,
  lifetimeCapMinor: 30000,
  startAt: "2026-12-01T00:00:00.000Z",
  endAt: "2026-12-31T23:59:00.000Z",
};

const QUESTIONS = [/housing/i, /about jobs/i, /credit or financial/i, /social issues/i];

/** The "No" and "Yes" radios of one special category question. */
function answers(question: RegExp) {
  const group = screen.getByRole("radiogroup", { name: question });
  return { no: within(group).getByRole("radio", { name: "No" }), yes: within(group).getByRole("radio", { name: "Yes" }) };
}
const checked = (el: HTMLElement) => el.getAttribute("aria-checked") === "true";
const sent = (call: number) => saveCampaign.mock.calls[call]![1] as FormData;

describe("CampaignBuilder special ad categories", () => {
  it("prefills the saved answers and keeps them after a save", async () => {
    const user = userEvent.setup();
    saveCampaign.mockResolvedValue({ ok: "Saved." });
    render(
      <ConfirmProvider>
        <CampaignBuilder
          slug="acme"
          accounts={accounts}
          monthlyCap={null}
          initial={initial}
          specialCategories={{ housing: "no", employment: "no", credit: "no", social_issues: "no" }}
        />
      </ConfirmProvider>,
    );

    for (const q of QUESTIONS) expect(checked(answers(q).no)).toBe(true);

    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "Saved.");
    const first = sent(0);
    expect(first.get("intent")).toBe("save");
    for (const key of ["housing", "employment", "credit", "social_issues"]) expect(first.get(`special_${key}`)).toBe("no");

    // Still answered after the save, so the next submit sends them again.
    for (const q of QUESTIONS) expect(checked(answers(q).no)).toBe(true);
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(saveCampaign).toHaveBeenCalledTimes(2));
    for (const key of ["housing", "employment", "credit", "social_issues"]) expect(sent(1).get(`special_${key}`)).toBe("no");
  });

  it("keeps answers picked by hand after a save, and after an error", async () => {
    const user = userEvent.setup();
    saveCampaign.mockResolvedValueOnce({ error: "Enter a daily budget and a total cap." }).mockResolvedValue({ ok: "Saved." });
    render(
      <ConfirmProvider>
        <CampaignBuilder slug="acme" accounts={accounts} monthlyCap={null} initial={initial} />
      </ConfirmProvider>,
    );

    for (const q of QUESTIONS) expect(checked(answers(q).no) || checked(answers(q).yes)).toBe(false);
    for (const q of QUESTIONS) await user.click(answers(q).no);

    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Enter a daily budget and a total cap.");
    for (const q of QUESTIONS) expect(checked(answers(q).no)).toBe(true);

    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "Saved.");
    for (const q of QUESTIONS) expect(checked(answers(q).no)).toBe(true);
    expect(sent(1).get("special_housing")).toBe("no");
  });
});
