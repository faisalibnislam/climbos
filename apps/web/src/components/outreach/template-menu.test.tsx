// @vitest-environment jsdom
// Outreach templates (G25): insert a saved email or snippet, save what's written, fill merge fields for one-off emails.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  listTemplates: vi.fn(async () => ({ templates: [] })),
  saveTemplate: vi.fn(async (_slug: string, t: { name: string; kind: string; subject: string | null; body: string }) => ({ template: { id: "new", ...t } })),
  deleteTemplate: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/app/outreach-template-actions", () => actions);

import { TemplateMenu, fillMergeFields, insertAtCaret, type OutreachTemplate } from "./template-menu";

afterEach(cleanup);

const SAVED: OutreachTemplate[] = [
  { id: "a", name: "Intro", kind: "email", subject: "Quick question for {{company|your team}}", body: "Hi {{first_name|there}}" },
  { id: "b", name: "Sign-off", kind: "snippet", subject: null, body: "Speak soon" },
];

describe("TemplateMenu", () => {
  it("inserts a saved template", async () => {
    const onInsert = vi.fn();
    render(<TemplateMenu slug="acme" canEdit initial={SAVED} current={() => ({ subject: "S", body: "B" })} onInsert={onInsert} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Templates" })));
    await act(async () => fireEvent.click(await screen.findByRole("menuitem", { name: "Snippet: Sign-off" })));
    expect(onInsert).toHaveBeenCalledWith(SAVED[1]);
  });

  it("saves what's written under a name", async () => {
    render(<TemplateMenu slug="acme" canEdit initial={[]} current={() => ({ subject: "Hello", body: "Hi {{first_name}}" })} onInsert={vi.fn()} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Templates" })));
    expect(await screen.findByRole("menuitem", { name: "No templates yet" })).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Save as template…" })));
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Dentists intro" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save template" })));
    expect(actions.saveTemplate).toHaveBeenCalledWith("acme", { name: "Dentists intro", kind: "email", subject: "Hello", body: "Hi {{first_name}}" });
  });
});

describe("one-off emails", () => {
  it("fill merge fields with what's known, else the fallback, else nothing", () => {
    expect(fillMergeFields("Hi {{first_name|there}} at {{company}}{{title}}", { first_name: "Ada", company: "" })).toBe("Hi Ada at ");
    expect(fillMergeFields("Hi {{ first_name | there }}", {})).toBe("Hi there");
  });

  it("put a snippet where the person was typing, or after what's there", () => {
    expect(insertAtCaret(null, "", "Thanks")).toBe("Thanks");
    expect(insertAtCaret(null, "Hello", "Thanks")).toBe("Hello\n\nThanks");
  });
});
