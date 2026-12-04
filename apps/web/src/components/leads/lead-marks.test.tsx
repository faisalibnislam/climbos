// @vitest-environment jsdom
// Owners, tags and lead status (docs/audit-basics-2026-12.md items 8 and 9): the record header, the bulk "Set" menu
// (ticked rows or all matching), creating, tagging and deleting tags with Undo, and the Filters popover's fields.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
const marks = vi.hoisted(() => ({
  setOwner: vi.fn(async () => ({ ok: "Owner: you", total: 1 })),
  setLeadStatus: vi.fn(async () => ({ ok: "Lead status: Not a fit", total: 1 })),
  tagRecords: vi.fn(async () => ({ ok: "Tagged", total: 1 })),
  createTag: vi.fn(async (_s: string, name: string) => ({ tag: { id: "00000000-0000-4000-8000-0000000000c3", name, color: "neutral" as const } })),
  updateTag: vi.fn(async () => ({ tag: { id: "00000000-0000-4000-8000-0000000000c1", name: "VIP", color: "green" as const } })),
  deleteTag: vi.fn(async () => ({ undo: "trash-1" })),
}));
const toasts = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/app/acme/leads/companies", useRouter: () => router, useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/lead-marks-actions", () => marks);
vi.mock("@/app/trash-actions", () => ({ restoreFromTrash: vi.fn(async () => ({ ok: "Restored" })) }));
vi.mock("@/components/ui/toast", async (orig) => ({ ...(await orig<object>()), toast: toasts.toast }));

import { MarksBulkMenu, MarksProvider, RecordMarks, StatusPill, TagPills, TagsFilterField, type MarksCtx } from "./lead-marks";

const VIP = { id: "00000000-0000-4000-8000-0000000000c1", name: "Hot", color: "red" as const };
const LATER = { id: "00000000-0000-4000-8000-0000000000c2", name: "Later", color: "neutral" as const };
const ctx: MarksCtx = { slug: "acme", me: "u1", members: [{ id: "u1", name: "Ada" }, { id: "u2", name: "Grace" }], tags: [VIP, LATER] };
const C1 = "00000000-0000-4000-8000-0000000000a1";

beforeEach(() => {
  for (const f of Object.values(marks)) f.mockClear();
  toasts.toast.mockClear();
});
afterEach(() => cleanup());

describe("pills", () => {
  it("shows a lead status and tags with +N past the limit", () => {
    render(
      <>
        <StatusPill status="meeting" />
        <StatusPill status="nonsense" />
        <TagPills list={[VIP, LATER, { ...LATER, id: "x", name: "Third" }]} max={2} />
      </>,
    );
    expect(screen.getByText("Meeting booked")).toBeTruthy();
    expect(screen.queryByText("nonsense")).toBeNull();
    expect(screen.getByText("Hot")).toBeTruthy();
    expect(screen.getByText("+1")).toBeTruthy();
  });
});

describe("RecordMarks", () => {
  it("shows the owner, a suggested status and tags, and sets the status by hand", async () => {
    render(<RecordMarks ctx={ctx} kind="company" id={C1} name="Acme" owner="u2" status="contacted" auto tagIds={[VIP.id]} canEdit />);
    expect(screen.getByRole("button", { name: /Owner: Grace/ })).toBeTruthy();
    expect(screen.getByText("auto")).toBeTruthy();
    expect(screen.getByText("Hot")).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Lead status: Contacted" })));
    await act(async () => void fireEvent.click(await screen.findByRole("button", { name: "Not a fit" })));
    expect(marks.setLeadStatus).toHaveBeenCalledWith("acme", { kind: "company", ids: [C1] }, "not_a_fit");
    expect(toasts.toast).toHaveBeenCalledWith("Lead status: Not a fit", { tone: "success" });
  });

  it("is read-only for viewers", () => {
    render(<RecordMarks ctx={ctx} kind="person" id={C1} name="Ann" owner={null} status="new" canEdit={false} />);
    expect((screen.getByRole("button", { name: /Owner: none/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /Add a tag/ })).toBeNull();
  });

  it("gives a deal an owner, and has no status or tags", async () => {
    render(<RecordMarks ctx={ctx} kind="deal" id={C1} name="Big deal" owner={null} canEdit />);
    expect(screen.queryByRole("button", { name: /Lead status/ })).toBeNull();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Owner: none/ })));
    await act(async () => void fireEvent.click(await screen.findByRole("button", { name: "Me (Ada)" })));
    expect(marks.setOwner).toHaveBeenCalledWith("acme", { kind: "deal", ids: [C1] }, "u1", "you");
  });

  it("adds a new tag inline and tags the record with it", async () => {
    render(<RecordMarks ctx={ctx} kind="person" id={C1} name="Ann" owner={null} status="new" canEdit />);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Add a tag/ })));
    fireEvent.change(await screen.findByRole("textbox", { name: "Find or add a tag" }), { target: { value: "  Trade   show " } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Add tag “Trade show”/ })));
    expect(marks.createTag).toHaveBeenCalledWith("acme", "Trade show");
    expect(marks.tagRecords).toHaveBeenCalledWith("acme", { kind: "person", ids: [C1] }, ["00000000-0000-4000-8000-0000000000c3"], true, "Trade show");
  });

  it("deletes a tag with Undo from Edit tags", async () => {
    render(<RecordMarks ctx={ctx} kind="company" id={C1} name="Acme" owner={null} status="new" canEdit />);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Add a tag/ })));
    await act(async () => void fireEvent.click(await screen.findByRole("button", { name: "Edit tags" })));
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Delete Hot" })));
    expect(marks.deleteTag).toHaveBeenCalledWith("acme", VIP.id);
    const [text, opts] = toasts.toast.mock.calls.at(-1)! as [string, { action?: { label: string } }];
    expect(text).toBe('Deleted the tag "Hot"');
    expect(opts.action?.label).toBe("Undo");
    expect(screen.queryByRole("textbox", { name: "Name of Hot" })).toBeNull();
  });

  it("recolours a tag with the app's colours only", async () => {
    render(<RecordMarks ctx={ctx} kind="company" id={C1} name="Acme" owner={null} status="new" canEdit />);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Add a tag/ })));
    await act(async () => void fireEvent.click(await screen.findByRole("button", { name: "Edit tags" })));
    const colours = screen.getAllByRole("group", { name: "Colour" })[0]!;
    expect([...colours.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual(["Grey", "Green", "Orange", "Red"]);
    await act(async () => void fireEvent.click(colours.querySelector('[aria-label="Green"]')!));
    expect(marks.updateTag).toHaveBeenCalledWith("acme", VIP.id, { color: "green" });
  });
});

describe("MarksBulkMenu", () => {
  it("tags every row the filters match", async () => {
    render(
      <MarksProvider value={ctx}>
        <MarksBulkMenu kind="person" ids={[]} query="q=cto&owner=me" count={240} />
      </MarksProvider>,
    );
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Set/ })));
    await act(async () => void fireEvent.click(await screen.findByRole("menuitem", { name: "Tags…" })));
    expect(await screen.findByText("Tags on all 240 matching")).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]!));
    expect(marks.tagRecords).toHaveBeenCalledWith("acme", { kind: "person", query: "q=cto&owner=me" }, [VIP.id], false, "Hot");
  });

  it("assigns the ticked rows to a teammate", async () => {
    render(
      <MarksProvider value={ctx}>
        <MarksBulkMenu kind="company" ids={[C1]} count={1} />
      </MarksProvider>,
    );
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Set/ })));
    await act(async () => void fireEvent.click(await screen.findByRole("menuitem", { name: "Owner…" })));
    expect(await screen.findByText("Owner of 1 company")).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Grace" })));
    expect(marks.setOwner).toHaveBeenCalledWith("acme", { kind: "company", ids: [C1] }, "u2", "Grace");
  });
});

describe("TagsFilterField", () => {
  it("sends the picked tags as one value, and all-of-them only with two or more", () => {
    const { container } = render(
      <form>
        <TagsFilterField tags={[VIP, LATER]} value={[VIP.id]} all={false} />
      </form>,
    );
    const form = container.querySelector("form")!;
    expect(new FormData(form).get("tags")).toBe(VIP.id);
    expect(screen.queryByRole("group", { name: "Match" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Later" }));
    fireEvent.click(screen.getByRole("button", { name: "All of them" }));
    expect(new FormData(form).get("tags")).toBe(`${VIP.id},${LATER.id}`);
    expect(new FormData(form).get("tag_mode")).toBe("all");
  });
});
