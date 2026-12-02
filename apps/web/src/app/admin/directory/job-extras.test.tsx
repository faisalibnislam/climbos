// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

// Recent jobs in the Mac app: Retry on a failed job sends its id to the engine's retry; the engine's note on why a run
// made no paid checks shows with a link to Admin › API keys.

const sent: string[] = [];
vi.mock("@/app/admin-directory-actions", () => ({
  retryDirectoryJob: async (_: unknown, fd: FormData) => {
    sent.push(String(fd.get("id")));
    return { ok: "Queued again." };
  },
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin/directory", useRouter: () => ({ refresh: () => {} }) }));

const { JobNote, RetryJob } = await import("./job-extras");
const { UIProvider } = await import("@/components/ui");

afterEach(cleanup);

describe("Recent jobs extras", () => {
  it("Retry sends the failed job's id", async () => {
    render(
      <UIProvider>
        <RetryJob id="0b3b4c62-4f5e-4a8b-9a0c-1d2e3f4a5b6c" />
      </UIProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await vi.waitFor(() => expect(sent).toEqual(["0b3b4c62-4f5e-4a8b-9a0c-1d2e3f4a5b6c"]));
  });

  it("shows the engine's note with a link to set up the keys, and nothing without a note", () => {
    const { container } = render(<JobNote note={undefined} link="/admin/keys" />);
    expect(container.textContent).toBe("");
    render(<JobNote note="Mailbox checks are off: add the Reacher key in Admin › API keys." link="/admin/keys" />);
    expect(screen.getByText(/Mailbox checks are off/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Set up keys" }).getAttribute("href")).toBe("/admin/keys");
  });

  it("never links outside Admin", () => {
    render(<JobNote note="No LinkedIn lookups." link="https://example.com" />);
    expect(screen.queryByRole("link")).toBeNull();
  });
});
