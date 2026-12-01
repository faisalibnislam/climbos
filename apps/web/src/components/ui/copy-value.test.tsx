// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyValue, copyText } from "./copy-value";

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
