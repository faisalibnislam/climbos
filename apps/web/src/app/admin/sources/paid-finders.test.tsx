// @vitest-environment jsdom
// Admin › Data sources' paid finder limit (G1): the month's line and meter, the warning at 80%, each paid call with
// its cost and full contact details to copy, reused lookups at $0, and the limit editable only by an Owner or Admin.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/admin-actions", () => ({ saveSetting: vi.fn(async () => ({ ok: "Saved." })) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/admin/sources", useSearchParams: () => new URLSearchParams() }));

import { PaidFinders, lookupWords, type PaidFindersData } from "./paid-finders";

const data: PaidFindersData = {
  cap_usd: 25,
  spent_usd: 20.5,
  held_usd: 0,
  remaining_usd: 4.5,
  month: "2026-12",
  from: "team",
  level: "warn",
  line: "$20.50 of $25 used in December, over 80%. Paid finders stop at $25.",
  finders: [
    { id: "hunter", label: "Hunter", usd_per_credit: 0.025 },
    { id: "bettercontact", label: "BetterContact", usd_per_credit: 0.049 },
  ],
  by_finder: [{ provider: "hunter", calls: 3, reused: 2, credits: 3, usd: 0.075 }],
  recent: [
    { id: "1", created_at: "2026-12-07T10:00:00Z", provider: "hunter", kind: "find_email", lookup_key: "find_email:jane|doe|acme.co.uk", outcome: "found", credits: 1, cost_usd: 0.025, result: { address: "jane.doe@acme.co.uk", status: "valid" }, workspace: "Acme", requested_by: "Owner" },
    { id: "2", created_at: "2026-12-07T10:01:00Z", provider: "hunter", kind: "find_email", lookup_key: "find_email:jane|doe|acme.co.uk", outcome: "reused", credits: 0, cost_usd: 0, result: { address: "jane.doe@acme.co.uk" }, workspace: "Acme", requested_by: "Owner" },
  ],
};

afterEach(cleanup);

describe("paid finders", () => {
  it("says what was looked up in words", () => {
    expect(lookupWords("find_email:jane|doe|acme.co.uk")).toBe("jane doe at acme.co.uk");
    expect(lookupWords("verify_email:jane@acme.co.uk")).toBe("jane@acme.co.uk");
    expect(lookupWords("firmographics:acme.co.uk")).toBe("acme.co.uk");
  });

  it("shows the warning, the meter and every paid call with its cost", async () => {
    render(<ul><PaidFinders data={data} canChange /></ul>);
    expect(screen.getByText(data.line)).toBeTruthy();
    expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("82");
    expect(screen.getByLabelText("Paid contact finders monthly limit in dollars")).toBeTruthy();
    expect(screen.getByText("Hunter: 3 paid, 2 reused, $0.07")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Paid calls/ }));
    await act(async () => {});
    expect(screen.getAllByText(/^Found · /).length).toBe(1);
    expect(screen.getAllByText(/Reused, not paid again/).length).toBe(1);
    expect(screen.getAllByRole("button", { name: "Copy email" }).length).toBe(2);
    expect(screen.getByText("$0.025")).toBeTruthy();
  });

  it("shows the limit read-only to someone who can't change it, and says when spending can't be read", () => {
    render(<ul><PaidFinders data={null} canChange={false} /></ul>);
    expect(screen.getByText("Couldn't read this month's spending.")).toBeTruthy();
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(screen.getByText("25")).toBeTruthy();
  });
});
