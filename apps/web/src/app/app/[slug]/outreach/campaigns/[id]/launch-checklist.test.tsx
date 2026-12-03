// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LaunchItem } from "@/lib/launch-checklist";

const sendCampaignTest = vi.fn();
const refresh = vi.fn();
let job: unknown = { state: "idle" };
vi.mock("@/app/outreach-campaign-actions", () => ({ sendCampaignTest: (...a: unknown[]) => sendCampaignTest(...a) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/use-job-request", () => ({ useJobRequest: (id: string | null) => (id ? job : { state: "idle" }) }));

import { LaunchChecklist } from "./launch-checklist";

const items: LaunchItem[] = [
  { key: "emails", title: "Write the emails", detail: "1 email written.", state: "done" },
  { key: "people", title: "Add people", detail: "No one is in this campaign yet.", state: "todo", href: "/app/acme/outreach/campaigns/c1/people", action: "Add people" },
  { key: "test", title: "Send a test to yourself", detail: "The first email, written for the first person, goes to your own address only.", state: "todo" },
  { key: "approval", title: "Approval", detail: "Send it for approval at the top of the page.", state: "todo" },
];

beforeEach(() => {
  cleanup();
  sendCampaignTest.mockReset();
  refresh.mockReset();
  job = { state: "idle" };
});

describe("LaunchChecklist", () => {
  it("shows what's ready, with one button for each gap", () => {
    render(<LaunchChecklist slug="acme" id="c1" items={items} people={0} canEdit testWaiting={null} />);
    const list = screen.getByRole("region", { name: "Before you launch" });
    expect(within(list).getByText("1 of 4 ready")).toBeTruthy();
    expect(within(list).getByRole("progressbar", { name: "Before you launch" }).getAttribute("aria-valuenow")).toBe("1");
    expect(within(list).getByRole("link", { name: "Add people" }).getAttribute("href")).toBe("/app/acme/outreach/campaigns/c1/people");
    expect(within(list).getByRole("button", { name: "Send a test to me" })).toBeTruthy();
  });

  it("sends a test to yourself and shows a bar until it's out", async () => {
    sendCampaignTest.mockResolvedValue({ request: "r1" });
    job = { state: "waiting", status: "running", retrying: false, progress: { stage: "Sending the test to you" } };
    render(<LaunchChecklist slug="acme" id="c1" items={items} people={1} canEdit testWaiting={null} />);
    await userEvent.click(screen.getByRole("button", { name: "Send a test to me" }));
    expect(sendCampaignTest).toHaveBeenCalledWith("acme", "c1");
    expect(await screen.findByRole("progressbar", { name: /Sending the test to you/ })).toBeTruthy();
  });

  it("says why a test can't go", async () => {
    sendCampaignTest.mockResolvedValue({ error: "Add people first: the test is written for the first person in the campaign." });
    render(<LaunchChecklist slug="acme" id="c1" items={items} people={0} canEdit testWaiting={null} />);
    await userEvent.click(screen.getByRole("button", { name: "Send a test to me" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Add people first: the test is written for the first person in the campaign.");
  });

  it("refreshes when the test is done, and hides the button from people who can't edit", () => {
    job = { state: "done", result: { message: "Sent." } };
    const { unmount } = render(<LaunchChecklist slug="acme" id="c1" items={items} people={1} canEdit testWaiting="r1" />);
    expect(refresh).toHaveBeenCalled();
    unmount();
    render(<LaunchChecklist slug="acme" id="c1" items={items} people={1} canEdit={false} testWaiting={null} />);
    expect(screen.queryByRole("button", { name: /test/ })).toBeNull();
  });
});
