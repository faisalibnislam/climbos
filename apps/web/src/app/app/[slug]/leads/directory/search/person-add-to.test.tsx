// @vitest-environment jsdom
// Find's person sheet: Add to list and Add to campaign (owner decision 8). A Directory person joins the leads first,
// then the list or campaign, in one press; a bar shows what is happening once it takes longer than 0.5 s; the row
// and the sheet say "In your leads" at once; and someone already a lead is reused, never added (or counted) twice.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/components/ui/provider";
import { createFakeDirectoryClient, samplePeople, type FakeDirectory } from "@/lib/directory-search-fake";
import type { DirectoryClient } from "@/lib/directory-search";
import { DATA_CHANGED_EVENT, type DataChange } from "@/lib/data-changed";
import { makeFakeJob } from "./job-view";
import { PeopleSearch } from "./people-search";
import type { LeadTargetActions } from "./person-add-to";

vi.mock("@/app/manual-run-actions", () => ({ startManualRun: async () => ({ error: "not in tests" }), cancelManualRun: async () => ({}) }));
vi.mock("@/app/leads-enrich-actions", () => ({ addSelectedToList: async () => ({ error: "use the fakes" }) }));
vi.mock("@/app/outreach-campaign-actions", () => ({ addPeople: async () => ({ error: "use the fakes" }), createCampaignDraft: async () => ({ error: "use the fakes" }) }));
const refresh = vi.fn();
vi.mock("next/navigation", async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ refresh, push: () => {} }) }));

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
  refresh.mockReset();
  vi.useRealTimers();
});

const LISTS = [{ id: "l1", name: "Leeds dentists" }];
const CAMPAIGNS = [{ id: "00000000-0000-4000-8000-0000000000c1", name: "Spring hello" }];

function fakes(delayMs = 0) {
  const wait = () => new Promise((r) => setTimeout(r, delayMs));
  return {
    addSelectedToList: vi.fn(async (_s: unknown, fd: FormData) => {
      await wait();
      return { ok: `Added 1 company to "${String(fd.get("list_name"))}".` };
    }),
    addPeople: vi.fn(async (_s: unknown, _fd: FormData) => {
      await wait();
      return { ok: "Added 1 person." };
    }),
    createCampaignDraft: vi.fn(async (_slug: string, _name: string) => ({ id: "00000000-0000-4000-8000-0000000000c2" })),
  };
}

function setup(client: DirectoryClient, actions: ReturnType<typeof fakes>, canEdit = true) {
  render(
    <UIProvider>
      <PeopleSearch
        ws="ws-1"
        slug="acme"
        canEdit={canEdit}
        client={client}
        lists={LISTS}
        campaigns={CAMPAIGNS}
        leadActions={actions as unknown as LeadTargetActions}
        remaining={null}
        query=""
        onQueryChange={() => {}}
        JobView={makeFakeJob({ stepMs: 30, result: {} })}
        debounceMs={0}
      />
    </UIProvider>,
  );
}

async function openSheet(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click((await screen.findAllByRole("button", { name }))[0]!);
  return screen.findByRole("dialog", { name });
}

function person(fake: FakeDirectory, i: number, name: string, inLeads: boolean) {
  const p = fake.people[i]!;
  Object.assign(p, { full_name: name, in_workspace: inLeads });
  return p;
}

describe("Find's person sheet: Add to list and Add to campaign", () => {
  it("adds a Directory person to the leads and their company to the list in one press, and shows it at once", async () => {
    const user = userEvent.setup();
    const fake = createFakeDirectoryClient({ people: samplePeople(8, 3) });
    const ann = person(fake, 1, "Ann Lister", false);
    const actions = fakes();
    const changes: DataChange[] = [];
    const listen = (e: Event) => changes.push((e as CustomEvent<DataChange>).detail);
    window.addEventListener(DATA_CHANGED_EVENT, listen);
    setup(fake, actions);
    const sheet = await openSheet(user, "Ann Lister");
    expect(within(sheet).getByRole("button", { name: "Add to my leads" })).toBeTruthy();

    await user.click(within(sheet).getByRole("button", { name: /^Add to list/ }));
    const popup = await screen.findByRole("dialog", { name: "Add Ann Lister to a list" });
    await user.click(within(popup).getByRole("button", { name: "Leeds dentists" }));

    expect(await screen.findByText(`Added to your leads. Added 1 company to "Leeds dentists".`)).toBeTruthy();
    expect(fake.calls.filter((c) => c.method === "addToLeads").map((c) => c.args)).toEqual([["ws-1", [ann.id]]]);
    const fd = actions.addSelectedToList.mock.calls[0]![1];
    expect([fd.get("slug"), fd.get("contact_ids"), fd.get("list_name")]).toEqual(["acme", `contact-${ann.id}`, "Leeds dentists"]);
    // Everywhere at once: the sheet, Find's rows (they read this person again) and the pages' loaders.
    expect(within(sheet).getByText("In your leads")).toBeTruthy();
    expect(changes).toContainEqual({ source: "directory-add", directoryPersonIds: [ann.id] });
    expect(refresh).toHaveBeenCalled();
    window.removeEventListener(DATA_CHANGED_EVENT, listen);
  });

  it("starts a new campaign and adds the person to it", async () => {
    const user = userEvent.setup();
    const fake = createFakeDirectoryClient({ people: samplePeople(8, 3) });
    const bo = person(fake, 2, "Bo Diaz", false);
    const actions = fakes();
    setup(fake, actions);
    const sheet = await openSheet(user, "Bo Diaz");
    await user.click(within(sheet).getByRole("button", { name: /^Add to campaign/ }));
    const popup = await screen.findByRole("dialog", { name: "Add Bo Diaz to a campaign" });
    expect(within(popup).getByRole("button", { name: "Spring hello" })).toBeTruthy();
    await user.type(within(popup).getByLabelText("Or new campaign"), "Autumn follow-up");
    await user.click(within(popup).getByRole("button", { name: "Add" }));

    expect(await screen.findByText("Added to your leads. Added 1 person. Open Outreach › Campaigns to review it.")).toBeTruthy();
    expect(actions.createCampaignDraft).toHaveBeenCalledWith("acme", "Autumn follow-up");
    const fd = actions.addPeople.mock.calls[0]![1];
    expect([fd.get("batch_id"), fd.get("contact_ids")]).toEqual(["00000000-0000-4000-8000-0000000000c2", `contact-${bo.id}`]);
  });

  it("reuses the lead someone already is: never added or counted twice", async () => {
    const user = userEvent.setup();
    const fake = createFakeDirectoryClient({ people: samplePeople(8, 3) });
    const cy = person(fake, 3, "Cy Okafor", true);
    const actions = fakes();
    setup(fake, actions);
    const sheet = await openSheet(user, "Cy Okafor");
    expect(within(sheet).getByText("In your leads")).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: /^Add to campaign/ }));
    await user.click(within(await screen.findByRole("dialog", { name: "Add Cy Okafor to a campaign" })).getByRole("button", { name: "Spring hello" }));

    expect(await screen.findByText("Already in your leads. Added 1 person. Open Outreach › Campaigns to review it.")).toBeTruthy();
    const fd = actions.addPeople.mock.calls[0]![1];
    expect([fd.get("batch_id"), fd.get("contact_ids")]).toEqual([CAMPAIGNS[0]!.id, `contact-${cy.id}`]);
    expect(actions.createCampaignDraft).not.toHaveBeenCalled();

    // The same person to a list next: still the one lead, nothing new added.
    await user.click(within(sheet).getByRole("button", { name: /^Add to list/ }));
    await user.click(within(await screen.findByRole("dialog", { name: "Add Cy Okafor to a list" })).getByRole("button", { name: "Leeds dentists" }));
    expect(await screen.findByText(`Already in your leads. Added 1 company to "Leeds dentists".`)).toBeTruthy();
    expect((actions.addSelectedToList.mock.calls[0]![1] as FormData).get("contact_ids")).toBe(`contact-${cy.id}`);
  });

  it("shows a bar with what is happening once the wait passes 0.5 s", async () => {
    const user = userEvent.setup();
    const fake = createFakeDirectoryClient({ people: samplePeople(8, 3) });
    person(fake, 1, "Ann Lister", false);
    const actions = fakes(900);
    setup(fake, actions);
    const sheet = await openSheet(user, "Ann Lister");
    await user.click(within(sheet).getByRole("button", { name: /^Add to list/ }));
    const popup = await screen.findByRole("dialog", { name: "Add Ann Lister to a list" });
    await user.click(within(popup).getByRole("button", { name: "Leeds dentists" }));
    expect(within(popup).queryByRole("progressbar")).toBeNull();
    const bar = await within(popup).findByRole("progressbar", {}, { timeout: 2000 });
    expect(bar.getAttribute("aria-label")).toBe(`Adding their company to "Leeds dentists"`);
    expect(within(popup).getByText(`Adding their company to "Leeds dentists"`)).toBeTruthy();
    expect(await screen.findByText(`Added to your leads. Added 1 company to "Leeds dentists".`, {}, { timeout: 3000 })).toBeTruthy();
  });

  it("says why when the person can't join the leads, and stops there", async () => {
    const user = userEvent.setup();
    const fake = createFakeDirectoryClient({ people: samplePeople(8, 3) });
    person(fake, 1, "Ann Lister", false);
    const limited: DirectoryClient = { ...fake, addToLeads: async () => ({ message: "", added: [], result: { added: 0, already: 0, skipped: 0, limited: 1, people: [] } }) };
    const actions = fakes();
    setup(limited, actions);
    const sheet = await openSheet(user, "Ann Lister");
    await user.click(within(sheet).getByRole("button", { name: /^Add to list/ }));
    const popup = await screen.findByRole("dialog", { name: "Add Ann Lister to a list" });
    await user.click(within(popup).getByRole("button", { name: "Leeds dentists" }));
    expect((await within(popup).findByRole("alert")).textContent).toBe("Your workspace has reached this month's Directory limit, so they can't join your leads.");
    expect(actions.addSelectedToList).not.toHaveBeenCalled();
    await act(async () => {});
    expect(within(sheet).queryByText("In your leads")).toBeNull();
  });

  it("isn't offered to people who can only search", async () => {
    const user = userEvent.setup();
    const fake = createFakeDirectoryClient({ people: samplePeople(8, 3) });
    person(fake, 1, "Ann Lister", false);
    setup(fake, fakes(), false);
    const sheet = await openSheet(user, "Ann Lister");
    await waitFor(() => expect(within(sheet).queryByRole("button", { name: /^Add to list/ })).toBeNull());
    expect(within(sheet).queryByRole("button", { name: /^Add to campaign/ })).toBeNull();
  });
});
