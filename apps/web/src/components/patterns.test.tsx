// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  useParams: () => ({ slug: "acme" }),
  usePathname: () => "/app/acme",
}));

import { ErrorView } from "./error-view";
import { DataTable } from "./ui/data-table";
import { EmptyState, PageHeader, Stat, StatGrid } from "./ui/page";
import { Segmented } from "./ui/segmented";
import { Tabs } from "./ui/tabs";
import { Tooltip } from "./ui/tooltip";
import { ConfirmProvider } from "./ui/confirm";
import { ChoiceGroup, MultiChips, Segmented as RowChoice, Tick } from "@/app/app/[slug]/runs/controls";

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
  refresh.mockClear();
});

const formData = (form: HTMLFormElement) => new FormData(form);

describe("Stat", () => {
  it("shows the label and the number in the figure style, with a meaning-coloured delta", () => {
    render(<Stat label="Visits" value="1,204" delta={{ label: "+12%", tone: "good" }} />);
    const value = screen.getByText("1,204");
    expect(value.className).toContain("figure");
    expect(value.className).toContain("text-figure");
    expect(screen.getByText("+12%").className).toContain("text-sage");
    expect(screen.getByText("Visits")).toBeTruthy();
  });

  it("is a link when it leads somewhere", () => {
    render(<Stat label="Waiting" value="3" href="/app/acme/approvals" />);
    expect(screen.getByRole("link").getAttribute("href")).toBe("/app/acme/approvals");
  });

  it("lays out 4 tiles as 2 or 4 across, never 3 plus 1", () => {
    const { container } = render(
      <StatGrid count={4}>
        <span />
      </StatGrid>,
    );
    const cls = (container.firstElementChild as HTMLElement).className;
    expect(cls).toContain("grid-cols-2");
    expect(cls).toContain("lg:grid-cols-4");
    expect(cls).not.toContain("grid-cols-3");
  });
});

describe("Tabs", () => {
  it("switches panels by click and arrow keys, with one underline style", async () => {
    const user = userEvent.setup();
    render(
      <Tabs
        label="Sections"
        tabs={[
          { value: "a", label: "Overview", content: <p>First panel</p> },
          { value: "b", label: "Sequence", content: <p>Second panel</p> },
        ]}
      />,
    );
    expect(screen.getByRole("tablist", { name: "Sections" })).toBeTruthy();
    expect(screen.getByText("First panel")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Sequence" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "Sequence" }).getAttribute("aria-selected")).toBe("true"));
    expect(screen.getByText("Second panel")).toBeTruthy();
    await user.keyboard("{ArrowLeft}");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Overview"));
  });
});

describe("Segmented", () => {
  it("posts its value like a radio group and moves with the arrow keys", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <form data-testid="f">
        <Segmented name="range" aria-label="Range" defaultValue="30" onValueChange={onChange} options={[{ value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "365", label: "A year" }]} />
      </form>,
    );
    const form = screen.getByTestId("f") as HTMLFormElement;
    expect(formData(form).get("range")).toBe("30");
    await user.click(screen.getByRole("radio", { name: "90 days" }));
    expect(formData(form).get("range")).toBe("90");
    await user.keyboard("{ArrowRight}");
    expect(formData(form).get("range")).toBe("365");
    expect(screen.getByRole("radio", { name: "A year" }).getAttribute("aria-checked")).toBe("true");
    expect(onChange).toHaveBeenLastCalledWith("365");
  });
});

describe("PageHeader, EmptyState and DataTable", () => {
  it("renders the one H1 and a one-line description", () => {
    render(<PageHeader title="Leads" description="Businesses and people to sell to." />);
    expect(screen.getByRole("heading", { level: 1, name: "Leads" })).toBeTruthy();
    expect(screen.getByText("Businesses and people to sell to.").className).toContain("truncate");
  });

  it("an all-done empty state has no action", () => {
    render(<EmptyState kind="all-done" icon={<span />} title="Nothing waiting" action={<button>Do it</button>} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows the empty state inside the frame and a dash for empty cells", () => {
    const columns = [
      { key: "name", header: "Name", cell: (r: { name: string; city: string }) => r.name },
      { key: "city", header: "City", cell: (r: { name: string; city: string }) => r.city },
    ];
    const { rerender } = render(<DataTable caption="Companies" columns={columns} rows={[]} rowKey={(r) => r.name} empty={<p>No companies match these filters</p>} />);
    expect(screen.getByText("No companies match these filters")).toBeTruthy();
    rerender(<DataTable caption="Companies" columns={columns} rows={[{ name: "Acme", city: "" }]} rowKey={(r) => r.name} count="1 company" />);
    expect(screen.getByText("1 company")).toBeTruthy();
    expect(screen.getAllByText("–").length).toBeGreaterThan(0);
  });
});

describe("Tooltip", () => {
  it("opens on keyboard focus and closes with Escape", async () => {
    const user = userEvent.setup();
    render(
      <Tooltip content="Search everything">
        <button type="button" aria-label="Search">
          S
        </button>
      </Tooltip>,
    );
    await user.tab();
    expect((await screen.findByRole("tooltip")).textContent).toBe("Search everything");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  });
});

describe("ErrorView (the error boundaries)", () => {
  it("explains the failure and Try again refetches and resets", async () => {
    const user = userEvent.setup();
    const reset = vi.fn();
    render(<ErrorView error={Object.assign(new Error("timeout"), { digest: "abc123" })} reset={reset} home="/app/acme" homeLabel="Back to overview" />);
    expect(screen.getByRole("heading", { name: "This page didn't load" })).toBeTruthy();
    expect(screen.getByText("Reference abc123")).toBeTruthy();
    expect(screen.queryByText(/timeout/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => {});
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Back to overview" }).getAttribute("href")).toBe("/app/acme");
  });
});

describe("Run screen controls", () => {
  it("post the names packages/runs reads: choice, rows, multi and the permission tick", { timeout: 30_000 }, async () => {
    const user = userEvent.setup();
    render(
      <ConfirmProvider>
        <form data-testid="f">
          <ChoiceGroup name="in:tone" label="Tone" value="warm" options={[{ value: "warm", label: "Warm" }, { value: "short", label: "Short" }]} />
          <RowChoice name="row:pick:a" label="Acme" value="skip" options={[{ value: "keep", label: "Keep" }, { value: "skip", label: "Skip" }]} />
          <MultiChips name="in:kinds" label="Kinds" value={["dental"]} options={[{ value: "dental", label: "Dental" }, { value: "legal", label: "Legal" }]} />
          <Tick name="attested">I have permission</Tick>
        </form>
      </ConfirmProvider>,
    );
    const form = screen.getByTestId("f") as HTMLFormElement;
    // The controls load as their own chunk (controls.tsx): wait for them.
    await screen.findByRole("checkbox", { name: "I have permission" }, { timeout: 10_000 });
    await screen.findByRole("radio", { name: "Short" }, { timeout: 10_000 });
    let fd = formData(form);
    expect(fd.get("in:tone")).toBe("warm");
    expect(fd.get("row:pick:a")).toBe("skip");
    expect(fd.getAll("in:kinds")).toEqual(["dental"]);
    expect(fd.get("attested")).toBeNull();

    await user.click(screen.getByRole("radio", { name: "Short" }));
    await user.click(screen.getByRole("radio", { name: "Keep" }));
    await user.click(screen.getByRole("checkbox", { name: "Legal" }));
    await user.click(screen.getByRole("checkbox", { name: "I have permission" }));
    fd = formData(form);
    expect(fd.get("in:tone")).toBe("short");
    expect(fd.get("row:pick:a")).toBe("keep");
    expect(fd.getAll("in:kinds").sort()).toEqual(["dental", "legal"]);
    expect(fd.get("attested")).toBe("on");
  });
});
