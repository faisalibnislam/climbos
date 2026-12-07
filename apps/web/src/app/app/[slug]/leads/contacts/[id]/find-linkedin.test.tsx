// @vitest-environment jsdom
// "Find LinkedIn" on a lead (G17: link lookup only): it asks the Mac's climbos_linkedin_lookup, says what happened
// in one line, refreshes the page when a profile was saved, and offers a weaker match with copy, open and "Use this".
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ rpc }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));

import { FindLinkedIn } from "./find-linkedin";

afterEach(() => {
  cleanup();
  rpc.mockReset();
  refresh.mockReset();
});

describe("Find LinkedIn", () => {
  it("saves a confident match and refreshes", async () => {
    rpc.mockResolvedValue({ data: { saved: "https://www.linkedin.com/in/jane-doe", source: "directory", searched: false, message: "LinkedIn saved from the Directory (same email)." }, error: null });
    render(<FindLinkedIn workspaceId="ws" contactId="c1" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Find LinkedIn" })));
    expect(rpc).toHaveBeenCalledWith("climbos_linkedin_lookup", { ws: "ws", contact_id: "c1" });
    expect(screen.getByText("LinkedIn saved from the Directory (same email).")).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
  });

  it("offers a possible match to confirm", async () => {
    rpc.mockResolvedValueOnce({ data: { possible: { url: "https://www.linkedin.com/in/jane-doe", title: "Jane Doe - Acme | LinkedIn", confidence: 0.55 }, searched: true, message: "A possible match. Check it's them, then use it." }, error: null });
    render(<FindLinkedIn workspaceId="ws" contactId="c1" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Find LinkedIn" })));
    expect(screen.getByText("linkedin.com/in/jane-doe")).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: { saved: "https://www.linkedin.com/in/jane-doe", source: "confirmed", searched: false, message: "LinkedIn saved." }, error: null });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Use this" })));
    expect(rpc).toHaveBeenLastCalledWith("climbos_linkedin_lookup", { ws: "ws", contact_id: "c1", save_url: "https://www.linkedin.com/in/jane-doe" });
    expect(refresh).toHaveBeenCalled();
  });

  it("shows the error", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "Only people who can edit this workspace can look up LinkedIn profiles." } });
    render(<FindLinkedIn workspaceId="ws" contactId="c1" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Find LinkedIn" })));
    expect(screen.getByRole("alert").textContent).toContain("Only people who can edit");
  });
});
