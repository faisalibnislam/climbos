// @vitest-environment jsdom
// Find shows what an action stored, at once (docs/action-results.md). The owner's report from 1.2.02: Enrich on a
// person's sheet said "LinkedIn profile found", but after Done the sheet still said "No LinkedIn" and the email
// "Not checked". The sheet kept the person it opened with and the results were never read again. Here the run's
// job is stubbed and its findings are written into the fake Directory, as the engine writes them.
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/components/ui/provider";
import { createFakeDirectoryClient, samplePeople, type FakeDirectory } from "@/lib/directory-search-fake";
import type { JobProgress } from "@/lib/use-job-request";
import { makeFakeJob } from "./job-view";
import { PeopleSearch } from "./people-search";

const jobs = vi.hoisted(() => ({ byId: new Map<string, unknown>(), onRun: null as null | (() => void) }));
vi.mock("@/app/manual-run-actions", () => ({
  startManualRun: async (i: { dryRun: boolean }) => {
    if (!i.dryRun) jobs.onRun?.();
    return { requestId: i.dryRun ? "estimate-1" : "run-1" };
  },
  cancelManualRun: async () => ({}),
}));
// The person sheet's Add to list and Add to campaign use People's server actions (person-add-to.test.tsx covers them).
vi.mock("@/app/leads-enrich-actions", () => ({ addSelectedToList: async () => ({ error: "not in tests" }) }));
vi.mock("@/app/outreach-campaign-actions", () => ({ addPeople: async () => ({ error: "not in tests" }), createCampaignDraft: async () => ({ error: "not in tests" }) }));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ refresh: () => {}, push: () => {} }), useParams: () => ({ slug: "acme" }) }));
vi.mock("@/lib/use-job-request", () => ({
  useJobRequest: (id: string | null) => (id ? ((jobs.byId.get(id) as JobProgress) ?? { state: "waiting", status: "queued", retrying: false, progress: null }) : { state: "idle" }),
}));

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
  jobs.byId.clear();
  jobs.onRun = null;
});

function setup(fake: FakeDirectory) {
  render(
    <UIProvider>
      <PeopleSearch ws="ws-1" slug="acme" canEdit canPay client={fake} lists={[]} remaining={null} query="" onQueryChange={() => {}} JobView={makeFakeJob({ stepMs: 30, result: {} })} debounceMs={0} />
    </UIProvider>,
  );
}

const CHECKED = "2026-12-02T09:00:00.000Z";

describe("Find after an action", () => {
  it("Enrich on the person sheet: the saved LinkedIn and the email check show on the sheet and the row without a reload", async () => {
    const user = userEvent.setup();
    const fake = createFakeDirectoryClient({ people: samplePeople(8, 3) });
    const mark = fake.people[0]!;
    Object.assign(mark, { full_name: "Mark Harripersad", email: "mark@griplimited.com", has_email: true, linkedin_url: null, email_status: "unverified", email_checked_at: null });
    setup(fake);
    await user.click((await screen.findAllByRole("button", { name: "Mark Harripersad" }))[0]!);
    const sheet = await screen.findByRole("dialog", { name: "Mark Harripersad" });
    expect(within(sheet).getByText("No LinkedIn")).toBeTruthy();
    expect(within(sheet).getAllByText("Not checked").length).toBeGreaterThan(0);

    // The run: the engine saves the LinkedIn and the check's "unknown" with its date, then the job ends.
    jobs.byId.set("estimate-1", { state: "done", result: { dry_run: true, kind: "enrich", include_paid_allowed: true, message: "1 Directory record to update for the whole team.", preview: [], estimate: { targets: 1, toRun: 1, fresh: 0, notSetUp: [], fits: true, refusal: null, rows: [] } } });
    jobs.onRun = () => {
      Object.assign(mark, { linkedin_url: "https://www.linkedin.com/in/mark-harripersad", email_checked_at: CHECKED });
      jobs.byId.set("run-1", {
        state: "done",
        result: {
          kind: "enrich",
          directory: true,
          message: "Enrichment done: 1 updated. Paid: 1 web search: LinkedIn saved.",
          touched: { directory_person_ids: [mark.id] },
          items: [{ ref: `directory:${mark.id}`, label: "Mark Harripersad", outcomes: [{ part: "linkedin", status: "updated", text: "LinkedIn saved" }], paid: { web_search: 1 } }],
        },
      });
    };
    await user.click(within(sheet).getByRole("button", { name: /Enrich/ }));
    const dialog = await screen.findByRole("dialog", { name: /Enrich: Mark Harripersad/ });
    await user.click(await within(dialog).findByRole("button", { name: /^Enrich/ }));
    expect((await within(dialog).findByRole("status")).textContent).toBe("Enrichment done: 1 updated. Paid: 1 web search: LinkedIn saved.");
    await user.click(within(dialog).getByRole("button", { name: "Done" }));

    const after = screen.getByRole("dialog", { name: "Mark Harripersad" });
    await waitFor(() => expect(within(after).getByRole("link", { name: "linkedin.com/in/mark-harripersad" })).toBeTruthy());
    expect(within(after).queryByText("No LinkedIn")).toBeNull();
    expect(within(after).getAllByText("Can't verify · checked 2 Dec").length).toBeGreaterThan(0);
    // The total and every filter count are read again too.
    expect(fake.calls.filter((c) => c.method === "searchCounts").at(-1)?.args[0]).toMatchObject({ facets: expect.arrayContaining(["seniority"]) });
    // The row in the table too.
    const row = screen.getAllByRole("row", { hidden: true }).find((r) => r.textContent?.includes("Mark Harripersad"))!;
    expect(within(row).getByText("Can't verify · checked 2 Dec")).toBeTruthy();
  });

  it("a Possible LinkedIn shows with Accept and Reject; Accept saves it and the sheet shows it", async () => {
    const user = userEvent.setup();
    const fake = createFakeDirectoryClient({ people: samplePeople(8, 3) });
    const dee = fake.people[1]!;
    Object.assign(dee, { full_name: "Dee", linkedin_url: null, linkedin_candidate: { url: "https://www.linkedin.com/in/dee-gamma", title: "Dee - Founder - Gamma | LinkedIn", found_at: CHECKED } });
    setup(fake);
    await user.click((await screen.findAllByRole("button", { name: "Dee" }))[0]!);
    const sheet = await screen.findByRole("dialog", { name: "Dee" });
    expect(within(sheet).getByText("Possible LinkedIn:")).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(within(sheet).queryByText("Possible LinkedIn:")).toBeNull());
    expect(within(sheet).getByRole("link", { name: "linkedin.com/in/dee-gamma" })).toBeTruthy();
    expect(fake.calls.find((c) => c.method === "decideLinkedIn")?.args).toEqual(["ws-1", dee.id, "https://www.linkedin.com/in/dee-gamma", "accept"]);
  });

  it("Find company name: the website's name shows on the sheet and on every row at that company", async () => {
    const user = userEvent.setup();
    const fake = createFakeDirectoryClient({ people: samplePeople(8, 3) });
    const [ann, bo] = [fake.people[0]!, fake.people[1]!];
    const co = { id: "d:upmerch.com", name: "upmerch.com", domain: "upmerch.com", industry: null, employees: null, revenue: null, city: null, country: null };
    Object.assign(ann, { full_name: "Ann Upton", company: { ...co } });
    Object.assign(bo, { full_name: "Bo Upton", company: { ...co } });
    fake.companyNames["upmerch.com"] = "UpMerch";
    setup(fake);
    await user.click((await screen.findAllByRole("button", { name: "Ann Upton" }))[0]!);
    const sheet = await screen.findByRole("dialog", { name: "Ann Upton" });
    await user.click(within(sheet).getByRole("button", { name: "Find company name" }));
    await waitFor(() => expect(within(sheet).getByRole("button", { name: "Find everyone at UpMerch" })).toBeTruthy());
    expect(fake.calls.find((c) => c.method === "findCompanyName")?.args).toEqual(["ws-1", "upmerch.com", false]);
    const row = screen.getAllByRole("row", { hidden: true }).find((r) => r.textContent?.includes("Bo Upton"))!;
    await waitFor(() => expect(within(row).getByText("UpMerch")).toBeTruthy());
  });

  it("a person the search no longer matches is read again by id, so the open sheet still updates", async () => {
    const user = userEvent.setup();
    const fake = createFakeDirectoryClient({ people: samplePeople(8, 3) });
    const p = fake.people[2]!;
    Object.assign(p, { full_name: "Zed Zebra", linkedin_url: null });
    setup(fake);
    await user.click((await screen.findAllByRole("button", { name: "Zed Zebra" }))[0]!);
    const sheet = await screen.findByRole("dialog", { name: "Zed Zebra" });
    // The change drops them from the current results (as a "No LinkedIn" filter would), and is announced.
    p.linkedin_url = "https://www.linkedin.com/in/zed";
    const search = fake.search.bind(fake);
    fake.search = async (req, signal) => (req.ids ? search(req, signal) : { ...(await search(req, signal)), people: [] });
    const { announceDataChanged } = await import("@/lib/data-changed");
    announceDataChanged({ source: "manual-run", directoryPersonIds: [p.id] });
    await waitFor(() => expect(within(sheet).getByRole("link", { name: "linkedin.com/in/zed" })).toBeTruthy());
  });
});
