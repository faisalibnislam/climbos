// @vitest-environment jsdom
// People basics on the page: the Edit dialog's fields save themselves (and say where a value came from), Add person
// offers someone already in the leads instead of a second record, notes can be changed and deleted (with a climbOS
// dialog, never the browser's), and Never contact shows why someone can't be emailed.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/components/ui/provider";
import type { ContactState, EditablePerson } from "@/lib/person-fields";

const actions = vi.hoisted(() => ({
  savePersonField: vi.fn(async (..._a: unknown[]) => ({ ok: true }) as { ok: true } | { error: string }),
  findCompanies: vi.fn(async (..._a: unknown[]) => [{ value: "00000000-0000-4000-8000-0000000000c1", label: "Smile Dental", hint: "smiledental.co.uk" }]),
  personForEdit: vi.fn(),
  addNote: vi.fn(async (..._a: unknown[]) => ({ ok: true })),
  editNote: vi.fn(async (..._a: unknown[]) => ({ ok: true })),
  deleteNote: vi.fn(async (..._a: unknown[]): Promise<{ ok: boolean; undo?: string }> => ({ ok: true })),
  setNeverContact: vi.fn(),
  createPerson: vi.fn(),
}));
vi.mock("@/app/person-actions", () => actions);
const push = vi.fn();
vi.mock("next/navigation", async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ refresh: () => {}, push }) }));

import { PersonEditFields } from "./person-edit-dialog";
import { AddPersonForm } from "./add-person-dialog";
import { NoteRow } from "./notes-panel";
import { NeverContact } from "./never-contact";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function () {};
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(() => {
  cleanup();
  Object.values(actions).forEach((f) => f.mockClear());
  vi.useRealTimers();
});

const ID = "00000000-0000-4000-8000-0000000000a1";
const ana: EditablePerson = {
  id: ID,
  full_name: "Ana Lee",
  role: "Manager",
  email: "ana@smiledental.co.uk",
  other_emails: ["ana@gmail.com"],
  phone: null,
  other_phones: [],
  linkedin_url: null,
  company_id: null,
  company_name: null,
  location: null,
  notes: null,
  enrichment: { email: { source: "website" }, role: { source: "workspace", manual: true } },
};

describe("PersonEditFields", () => {
  it("saves a field after typing stops, marked as the field it is", async () => {
    const user = userEvent.setup();
    render(
      <UIProvider>
        <PersonEditFields slug="acme" person={ana} />
      </UIProvider>,
    );
    expect(screen.getByText("Edited by hand")).toBeTruthy();
    expect(screen.getByText("From their website")).toBeTruthy();
    const title = screen.getByLabelText("Job title");
    await user.clear(title);
    await user.type(title, "Practice owner");
    await user.tab();
    await waitFor(() => expect(actions.savePersonField).toHaveBeenCalledWith("acme", ID, "role", "Practice owner"));
    await waitFor(() => expect(screen.getAllByText("Saved").length).toBeGreaterThan(0));
  });

  it("never sends an email that doesn't look right", async () => {
    const user = userEvent.setup();
    render(
      <UIProvider>
        <PersonEditFields slug="acme" person={ana} />
      </UIProvider>,
    );
    const email = screen.getByLabelText("Email");
    await user.clear(email);
    await user.type(email, "ana@");
    await user.tab();
    expect(await screen.findByText("That email doesn't look right.")).toBeTruthy();
    expect(actions.savePersonField).not.toHaveBeenCalledWith("acme", ID, "email", expect.anything());
  });

  it("adds and removes other emails, saving the whole list each time", async () => {
    const user = userEvent.setup();
    render(
      <UIProvider>
        <PersonEditFields slug="acme" person={ana} />
      </UIProvider>,
    );
    await user.type(screen.getByLabelText("Other emails"), "Ana.Lee@Outlook.com{Enter}");
    await waitFor(() => expect(actions.savePersonField).toHaveBeenCalledWith("acme", ID, "other_emails", ["ana@gmail.com", "ana.lee@outlook.com"]));
    await user.click(screen.getByRole("button", { name: "Remove ana@gmail.com" }));
    await waitFor(() => expect(actions.savePersonField).toHaveBeenCalledWith("acme", ID, "other_emails", ["ana.lee@outlook.com"]));
    // The full address shows, with its own Copy button.
    expect(screen.getByRole("button", { name: /Copy email/ })).toBeTruthy();
  });

  it("shows the database's reason when a save is refused", async () => {
    actions.savePersonField.mockResolvedValueOnce({ error: "Ben Ode already has that email." });
    const user = userEvent.setup();
    render(
      <UIProvider>
        <PersonEditFields slug="acme" person={ana} />
      </UIProvider>,
    );
    const email = screen.getByLabelText("Email");
    await user.clear(email);
    await user.type(email, "ben@bright.example");
    await user.tab();
    expect(await screen.findByText(/Ben Ode already has that email/)).toBeTruthy();
  });
});

describe("AddPersonForm", () => {
  it("offers someone already in the leads, and adds a new person only when asked", async () => {
    actions.createPerson
      .mockResolvedValueOnce({ error: "This person may already be in your leads.", duplicates: [{ id: ID, name: "Ana Lee", matched_on: "email" }] })
      .mockResolvedValueOnce({ ok: "Added Ana Lee", link: "/app/acme/leads/contacts/new-id" });
    const done = vi.fn();
    const user = userEvent.setup();
    render(
      <UIProvider>
        <AddPersonForm slug="acme" onDone={done} />
      </UIProvider>,
    );
    await user.type(screen.getByLabelText("Full name"), "Ana Lee");
    await user.type(screen.getByLabelText("Email"), "ana@smiledental.co.uk");
    await user.click(screen.getByRole("button", { name: "Add person" }));
    expect(await screen.findByText("This person may already be in your leads.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open" }).getAttribute("href")).toBe(`/app/acme/leads/contacts/${ID}`);
    const first = actions.createPerson.mock.calls[0]![1] as FormData;
    expect(first.get("add_anyway")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add as a new person" }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    const second = actions.createPerson.mock.calls[1]![1] as FormData;
    expect(second.get("add_anyway")).toBe("on");
    expect(second.get("company_id")).toBe("");
    expect(push).toHaveBeenCalledWith("/app/acme/leads/contacts/new-id");
  });
});

describe("NoteRow", () => {
  const note = { id: 5, text: "Call back Monday", who: "u1", whoName: "Faisal", at: "2026-12-01T10:00:00Z", editedAt: null, canChange: true };

  it("changes a note in place", async () => {
    const user = userEvent.setup();
    render(
      <UIProvider>
        <ul>
          <NoteRow slug="acme" note={note} />
        </ul>
      </UIProvider>,
    );
    expect(screen.getByText(/Faisal/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const box = screen.getByLabelText("Note");
    await user.clear(box);
    await user.type(box, "Call back Tuesday");
    await user.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(actions.editNote).toHaveBeenCalledWith("acme", 5, "Call back Tuesday"));
  });

  it("moves the note to the Trash without asking, and says so with Undo", async () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    actions.deleteNote.mockResolvedValueOnce({ ok: true, undo: "00000000-0000-4000-8000-000000000001" });
    const user = userEvent.setup();
    render(
      <UIProvider>
        <ul>
          <NoteRow slug="acme" note={note} />
        </ul>
      </UIProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(actions.deleteNote).toHaveBeenCalledWith("acme", 5));
    expect(await screen.findByText("Note moved to the Trash.")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("offers nothing to change on someone else's note", () => {
    render(
      <UIProvider>
        <ul>
          <NoteRow slug="acme" note={{ ...note, canChange: false }} />
        </ul>
      </UIProvider>,
    );
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });
});

describe("NeverContact", () => {
  const base: ContactState = { addresses: ["ana@x.com"], unsubscribed_at: null, outreach_status: null, blocks: [], never_contact: false };

  it("turns on and shows the result", async () => {
    actions.setNeverContact.mockResolvedValueOnce({ ok: true, state: { ...base, never_contact: true, blocks: [{ value: "ana@x.com", reason: "manual", kind: "address", manual: true, at: "2026-12-04T10:00:00Z" }] } });
    const user = userEvent.setup();
    render(
      <UIProvider>
        <NeverContact slug="acme" id={ID} initial={base} canEdit />
      </UIProvider>,
    );
    expect(screen.getByText("Nothing stops climbOS emailing them.")).toBeTruthy();
    await user.click(screen.getByRole("switch"));
    await waitFor(() => expect(actions.setNeverContact).toHaveBeenCalledWith("acme", ID, true));
    await waitFor(() => expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true"));
  });

  it("says why else they can't be emailed, and needs an email to switch on", async () => {
    render(
      <UIProvider>
        <NeverContact
          slug="acme"
          id={ID}
          initial={{ ...base, unsubscribed_at: "2026-11-02T10:00:00Z", blocks: [{ value: "x.com", reason: "requested", kind: "domain", manual: false, at: "2026-11-01T10:00:00Z" }] }}
          canEdit
        />
      </UIProvider>,
    );
    expect(screen.getByText(/Unsubscribed on/)).toBeTruthy();
    expect(screen.getByText(/whole domain \(x\.com\)/)).toBeTruthy();
    cleanup();
    await act(async () => {
      render(
        <UIProvider>
          <NeverContact slug="acme" id={ID} initial={{ ...base, addresses: [] }} canEdit />
        </UIProvider>,
      );
    });
    expect(screen.getByRole("switch").hasAttribute("data-disabled") || screen.getByRole("switch").getAttribute("aria-disabled") === "true").toBe(true);
    expect(screen.getByText(/Add an email first/)).toBeTruthy();
  });
});
