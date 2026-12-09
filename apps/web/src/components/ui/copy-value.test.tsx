// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyValue, DomainText, copyText } from "./copy-value";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const clipboard = (writeText: (t: string) => Promise<void>) => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

describe("CopyValue", () => {
  it("copies the exact value, keeps the link's own action and confirms with Copied", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    clipboard(writeText);
    const opened = vi.fn();
    render(
      <div onClick={opened}>
        <CopyValue value="  amy@alpha.io " label="email">
          <a href="mailto:amy@alpha.io">amy@alpha.io</a>
        </CopyValue>
      </div>,
    );
    expect(screen.getByRole("link", { name: "amy@alpha.io" }).getAttribute("href")).toBe("mailto:amy@alpha.io");
    fireEvent.click(screen.getByRole("button", { name: "Copy email" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("  amy@alpha.io "));
    expect(await screen.findByText("Copied")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Copied email");
    // The click stays with the button: a clickable row around it doesn't open.
    expect(opened).not.toHaveBeenCalled();
  });

  it("hides Copied again after a moment", async () => {
    vi.useFakeTimers();
    clipboard(async () => undefined);
    render(<CopyValue value="+1 512 555 0001" label="phone" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy phone" }));
    });
    expect(screen.getByText("Copied")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    expect(screen.queryByText("Copied")).toBeNull();
  });

  it("shows no button for empty values", () => {
    render(
      <>
        <CopyValue value={null} label="phone">
          No phone
        </CopyValue>
        <CopyValue value="" label="email" />
        <CopyValue value="   " label="title">
          -
        </CopyValue>
        <CopyValue value={undefined} label="LinkedIn URL" />
      </>,
    );
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(document.body.textContent).toContain("No phone");
  });

  it("falls back to a selection copy when the async clipboard is refused", async () => {
    clipboard(async () => {
      throw new Error("NotAllowedError");
    });
    const exec = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: exec });
    expect(await copyText("alpha.io")).toBe(true);
    expect(exec).toHaveBeenCalledWith("copy");
    // The helper textarea is gone again.
    expect(document.querySelector("textarea")).toBeNull();
  });
});

describe("CopyValue's ↗ (open in the browser)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("shows beside Copy for a website, revealed on hover and keyboard focus, with a Tooltip and aria-label", () => {
    render(
      <CopyValue value="bombardier.com" label="domain" open="bombardier.com">
        <span>bombardier.com</span>
      </CopyValue>,
    );
    const open = screen.getByRole("button", { name: "Open bombardier.com in your browser" });
    // Hidden until the value is hovered or the button has keyboard focus, like Copy.
    expect(open.className).toContain("opacity-0");
    expect(open.className).toContain("group-hover/copy:opacity-100");
    expect(open.className).toContain("focus-visible:opacity-100");
    expect(open.closest("[data-tooltip]")).not.toBeNull();
    expect(open.closest(".group\\/copy")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Copy domain" })).toBeTruthy();
  });

  it("opens through the shell's opener in the Mac app, and the row's own click doesn't fire", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLIMBOS_DESKTOP", "1");
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    const row = vi.fn();
    render(
      <div onClick={row}>
        <CopyValue value="https://www.linkedin.com/in/jo" label="LinkedIn" open="https://www.linkedin.com/in/jo" />
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open linkedin.com in your browser" }));
    expect(row).not.toHaveBeenCalled();
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/__climbos/open-url", expect.objectContaining({ body: JSON.stringify({ url: "https://www.linkedin.com/in/jo" }) })));
  });

  it("gives no ↗ to anything that isn't a web address (emails, javascript:, blanks)", () => {
    render(
      <>
        <CopyValue value="jo@acme.test" label="email" open="mailto:jo@acme.test" />
        <CopyValue value="x" label="x" open="javascript:alert(1)" />
        <CopyValue value="y" label="y" open={null} />
        <CopyValue value="z" label="z" />
      </>,
    );
    expect(screen.queryAllByRole("button", { name: /in your browser/ })).toHaveLength(0);
    expect(screen.getAllByRole("button", { name: /^Copy / })).toHaveLength(4);
  });
});

describe("DomainText", () => {
  it("keeps every label whole and offers a break only after each dot", () => {
    const { container } = render(<DomainText domain="fennickandrowearchitects.example" />);
    expect(container.textContent).toBe("fennickandrowearchitects.example");
    expect(container.querySelectorAll("wbr")).toHaveLength(1);
    expect([...container.querySelectorAll(".whitespace-nowrap")].map((n) => n.textContent)).toEqual(["fennickandrowearchitects.", "example"]);
  });
});
