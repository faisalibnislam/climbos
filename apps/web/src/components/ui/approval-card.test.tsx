// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mergeParts } from "@/lib/merge-fields";
import { ApprovalCard, type ApprovalCardData, type DecideAction } from "./approval-card";

afterEach(cleanup);

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const card = (over: Partial<ApprovalCardData> = {}): ApprovalCardData => ({
  id: "a1",
  kind: "journey.activate",
  typeLabel: "Journey",
  headline: "Turn on Welcome: 2 emails to 14 people",
  approveLabel: "Approve and turn on",
  status: "pending",
  asked: "Asked by Faisal, 30 Nov 2026, 12:00",
  decided: null,
  reach: "14 people in this journey",
  cost: "No spend",
  note: null,
  source: { href: "/app/acme/journeys/j1", label: "Open journey" },
  editHref: "/app/acme/journeys/j1",
  preview: {
    type: "email",
    sample: { name: "Ada Lovelace", detail: "ada@example.com", real: true },
    emails: [
      { label: "Email 1", subject: mergeParts("Welcome, {{firstName}}", { firstName: "Ada" }), body: mergeParts("Hi [First name], visit {{link}}.", { firstName: "Ada" }) },
    ],
  },
  ...over,
});

describe("approval card", () => {
  it("renders merge fields for the sample recipient, with reach, cost and a verb-first approve", () => {
    const { container } = render(<ApprovalCard data={card()} canDecide decide={async () => undefined} />);
    expect(screen.getByRole("heading", { name: "Turn on Welcome: 2 emails to 14 people" })).toBeTruthy();
    expect(screen.getByText("14 people in this journey")).toBeTruthy();
    expect(screen.getByText("No spend")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve and turn on" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Reject/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Edit" }).getAttribute("href")).toBe("/app/acme/journeys/j1");
    // The person's value, not the raw code or [First name]; a field without a value shows its name.
    expect(container.textContent).not.toContain("[First name]");
    expect(container.textContent).not.toContain("{{");
    const fields = [...container.querySelectorAll("[data-merge]")].map((el) => el.textContent);
    expect(fields).toEqual(["First name: Ada", "First name: Ada", "Your link"]);
  });

  it("shows Approved at once and rolls back with the reason when the action fails", async () => {
    const user = userEvent.setup();
    const result = deferred<{ error?: string } | undefined>();
    const decide = vi.fn<DecideAction>(() => result.promise);
    render(<ApprovalCard data={card()} canDecide decide={decide} />);

    await user.click(screen.getByRole("button", { name: "Approve and turn on" }));
    // Optimistic: the decided tag shows and the preview collapses before the server answers.
    expect(screen.getByRole("status").textContent).toContain("Approved by you, just now");
    expect(screen.queryByRole("button", { name: "Approve and turn on" })).toBeNull();
    const fd = decide.mock.calls[0]![1];
    expect(fd.get("id")).toBe("a1");
    expect(fd.get("decision")).toBe("approve");

    await act(async () => result.resolve({ error: "Only owners and editors can approve." }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("button", { name: "Approve and turn on" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Only owners and editors can approve.");
  });

  it("rejects with an optional reason from the popover", async () => {
    const user = userEvent.setup();
    const decide = vi.fn<DecideAction>(async () => ({ ok: "Rejected." }));
    render(<ApprovalCard data={card()} canDecide decide={decide} />);
    await user.click(screen.getByRole("button", { name: /Reject/ }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox"), "Wrong tone");
    await user.click(within(dialog).getByRole("button", { name: "Reject" }));
    const fd = decide.mock.calls[0]![1];
    expect(fd.get("decision")).toBe("reject");
    expect(fd.get("note")).toBe("Wrong tone");
  });

  it("tells Members who approves instead of showing the buttons", () => {
    render(<ApprovalCard data={card()} canDecide={false} decide={async () => undefined} />);
    expect(screen.queryByRole("button", { name: "Approve and turn on" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Reject/ })).toBeNull();
    expect(screen.getByText("Ask an Owner or Admin to approve this.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remind them" })).toBeNull();
  });

  it("lets a Member remind the Owner and Admins", async () => {
    const user = userEvent.setup();
    const remind = vi.fn(async () => ({ ok: "Reminder sent." }));
    render(<ApprovalCard data={card()} canDecide={false} decide={async () => undefined} remind={remind} />);
    await user.click(screen.getByRole("button", { name: "Remind them" }));
    expect(await screen.findByText("Reminder sent.")).toBeTruthy();
    const fd = (remind.mock.calls[0] as unknown as [unknown, FormData])[1];
    expect(fd.get("id")).toBe(card().id);
    expect(screen.getByRole("button", { name: "Remind them" }).hasAttribute("disabled")).toBe(true);
  });
});
