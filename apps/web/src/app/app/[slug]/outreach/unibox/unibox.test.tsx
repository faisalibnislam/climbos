// @vitest-environment jsdom
// Unibox basics (docs/audit-basics-2026-12.md item 10): search, select and bulk actions, New email, Drafts and Sent,
// and a conversation linked to its person and company with Create deal and Forward.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
const actions = vi.hoisted(() => ({
  bulkUpdateThreads: vi.fn(async () => ({ ok: true })),
  bulkLabelThreads: vi.fn(async () => ({ ok: true })),
  setThreadLabel: vi.fn(async () => ({ ok: true })),
  updateThread: vi.fn(async () => ({ ok: true })),
  saveDraft: vi.fn(async () => ({ ok: true })),
  sendReply: vi.fn(async () => ({ ok: true })),
  saveLabel: vi.fn(),
  deleteLabel: vi.fn(),
  addAttachment: vi.fn(),
  removeAttachment: vi.fn(),
  attachmentFile: vi.fn(),
  saveNewDraft: vi.fn(async () => ({ ok: true, id: "t-new" })),
  discardNewDraft: vi.fn(),
  sendNewEmail: vi.fn(),
  forwardMessage: vi.fn(),
  createDealFromThread: vi.fn(),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/app/acme/outreach/unibox", useRouter: () => router, useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/outreach-inbox-actions", () => actions);
const marks = vi.hoisted(() => ({
  setOwner: vi.fn(async () => ({ ok: "Owner: Grace", total: 1 })),
  setLeadStatus: vi.fn(),
  tagRecords: vi.fn(),
  createTag: vi.fn(),
  updateTag: vi.fn(),
  deleteTag: vi.fn(),
}));
vi.mock("@/app/lead-marks-actions", () => marks);
vi.mock("@/app/task-actions", () => ({ createTask: vi.fn(), deleteTask: vi.fn(), setTaskDone: vi.fn(), updateTask: vi.fn() }));
const templates = vi.hoisted(() => ({
  listTemplates: vi.fn(async () => ({ templates: [{ id: "t1", name: "Thanks", kind: "snippet", subject: null, body: "Thanks {{first_name|there}}, speak soon." }] })),
  saveTemplate: vi.fn(),
  deleteTemplate: vi.fn(),
}));
vi.mock("@/app/outreach-template-actions", () => templates);

import { ConfirmProvider } from "@/components/ui/confirm";
import { Unibox, type Counts, type Message, type Thread } from "./unibox";

const thread = (id: string, extra: Partial<Thread> = {}): Thread => ({
  id,
  subject: "Quote",
  counterpart: `${id}@buyer.test`,
  counterpart_name: `Person ${id}`,
  snippet: "Sounds good",
  label: null,
  label_source: null,
  unread: true,
  last_inbound_at: "2026-12-01T10:00:00Z",
  last_message_at: "2026-12-01T10:00:00Z",
  draft_at: null,
  started_here: false,
  batch_id: null,
  mailbox_id: "m1",
  snoozed_until: null,
  remind_at: null,
  archived_at: null,
  draft_body: null,
  draft_source: null,
  contact_id: null,
  contact: null,
  ...extra,
});
const counts: Counts = { all: 2, unread: 2, snoozed: 0, drafts: 1, sent: 3, labels: {}, campaigns: {}, mailboxes: {} };
const mailboxes = [{ id: "m1", address: "ada@acme.test", provider: "gmail", status: "active", capabilities: ["send", "read"] }];
const filters = { label: null, campaign: null, mailbox: null, q: null };

const view = (over: Partial<Parameters<typeof Unibox>[0]> = {}) =>
  render(
    <ConfirmProvider>
      <Unibox
      slug="acme"
      canEdit
      canSend
      threads={[thread("a"), thread("b")]}
      counts={counts}
      customLabels={[]}
      campaigns={[]}
      mailboxes={mailboxes}
      filters={filters}
      selected={null}
      messages={[]}
      draftFiles={[]}
      currencySymbol="£"
      members={[{ id: "u1", name: "Ada" }, { id: "u2", name: "Grace" }]}
      me="u1"
      error={null}
      {...over}
      />
    </ConfirmProvider>,
  );

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  for (const f of Object.values(actions)) f.mockClear();
  marks.setOwner.mockClear();
  router.replace.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Unibox", () => {
  it("searches a moment after typing stops", async () => {
    view();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search conversations" }), { target: { value: "invoice" } });
    expect(router.replace).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(350));
    expect(router.replace).toHaveBeenCalledWith("/app/acme/outreach/unibox?q=invoice", { scroll: false });
  });

  it("selects every conversation and archives them together", async () => {
    view();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    expect(screen.getByText("2 selected")).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Archive" })));
    expect(actions.bulkUpdateThreads).toHaveBeenCalledWith("acme", ["a", "b"], { archived: true });
  });

  it("lists Drafts and Sent, and offers New email to the team only", () => {
    view();
    expect(screen.getAllByRole("link", { name: /Drafts/ }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: /Sent/ }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "New email" })).toBeTruthy();
    cleanup();
    view({ canEdit: false, canSend: false });
    expect(screen.queryByRole("button", { name: "New email" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Select all" })).toBeNull();
  });

  it("links a conversation to its person and company, with Create deal and Forward", () => {
    const t = thread("a", { contact_id: "c1", contact: { id: "c1", full_name: "Ann Buyer", company: { id: "co1", name: "Buyer Ltd" } } });
    const m: Message = { id: "msg", direction: "in", kind: "reply", status: "received", from_address: "a@buyer.test", from_name: "Ann", to_address: null, subject: "Quote", body_text: "Yes please", snippet: null, error: null, created_at: "2026-12-01T10:00:00Z", sent_at: null, received_at: "2026-12-01T10:00:00Z", attachments: [{ id: "f1", file_name: "brief.pdf", mime: "application/pdf", bytes: 2048 }] };
    view({ selected: t, messages: [m] });
    expect(screen.getByRole("link", { name: "Person a" }).getAttribute("href")).toBe("/app/acme/leads/contacts/c1");
    expect(screen.getByRole("link", { name: "Buyer Ltd" }).getAttribute("href")).toBe("/app/acme/leads/companies/co1");
    expect(screen.getByRole("button", { name: "Create deal" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Forward" })).toBeTruthy();
    expect(screen.getByText("brief.pdf")).toBeTruthy();
  });

  it("turns a conversation into a task for its person", async () => {
    const t = thread("a", { contact_id: "c1", contact: { id: "c1", full_name: "Ann Buyer", company: { id: "co1", name: "Buyer Ltd" } } });
    view({ selected: t });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "More" })));
    await act(async () => void fireEvent.click(await screen.findByRole("menuitem", { name: "New task" })));
    expect(await screen.findByText("For Ann Buyer at Buyer Ltd.")).toBeTruthy();
    expect((screen.getByDisplayValue("Reply to Ann Buyer") as HTMLInputElement).value).toBe("Reply to Ann Buyer");
  });

  it("has an Assigned to me view", () => {
    view({ counts: { ...counts, mine: 4 } });
    const link = screen.getAllByRole("link", { name: /Assigned to me/ })[0]!;
    expect(link.getAttribute("href")).toBe("/app/acme/outreach/unibox?label=mine");
    expect(link.textContent).toContain("4");
    cleanup();
    view({ filters: { ...filters, label: "mine" }, threads: [] });
    expect(screen.getByText("Nothing assigned to you")).toBeTruthy();
  });

  it("assigns the open conversation to a teammate", async () => {
    view({ selected: thread("a") });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Assigned to: no one/ })));
    await act(async () => void fireEvent.click(await screen.findByRole("button", { name: "Grace" })));
    expect(marks.setOwner).toHaveBeenCalledWith("acme", { kind: "thread", ids: ["a"] }, "u2", "Grace");
  });

  it("assigns the picked conversations together", async () => {
    view();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Assign" })));
    await act(async () => void fireEvent.click(await screen.findByRole("button", { name: "Me (Ada)" })));
    expect(marks.setOwner).toHaveBeenCalledWith("acme", { kind: "thread", ids: ["a", "b"] }, "u1", "you");
  });
});

describe("what a reply label did (G23)", () => {
  it("offers Mark Not a fit after Not interested, and says a task was made for Wrong person and Not now", async () => {
    const { LabelNote } = await import("./conversation");
    marks.setLeadStatus.mockResolvedValue({ ok: "Not a fit", total: 1 } as never);
    render(<LabelNote slug="acme" label="not_interested" contactId="c-1" canEdit />);
    expect(screen.getByText(/climbOS stopped their emails/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Mark Not a fit" })));
    expect(marks.setLeadStatus).toHaveBeenCalledWith("acme", { kind: "person", ids: ["c-1"] }, "not_a_fit");
    expect(screen.queryByRole("button", { name: "Mark Not a fit" })).toBeNull();
    cleanup();
    render(<LabelNote slug="acme" label="wrong_person" contactId="c-1" canEdit />);
    expect(screen.getByText(/task to ask who to talk to instead/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    const { container } = render(<LabelNote slug="acme" label="interested" contactId="c-1" canEdit />);
    expect(container.textContent).toBe("");
  });
});
