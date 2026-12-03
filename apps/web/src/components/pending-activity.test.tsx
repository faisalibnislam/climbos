// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PendingActivity, slowPart } from "./pending-activity";

describe("slowPart", () => {
  it("names what a request waits for in words", () => {
    expect(slowPart("climbos://localhost/rest/v1/rpc/lead_search")).toBe("lead search");
    expect(slowPart("http://climbos.localhost/rest/v1/companies?select=id")).toBe("reading companies");
    expect(slowPart("/storage/v1/object/logo.png")).toBe("a file");
    expect(slowPart("/__climbos/open-url")).toBe("open url");
  });
});

describe("PendingActivity", () => {
  let resolve: (r: Response) => void = () => {};
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"] });
    window.fetch = vi.fn(() => new Promise<Response>((r) => (resolve = r))) as unknown as typeof fetch;
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const pressAndWait = (label: string) => {
    const b = document.createElement("button");
    b.textContent = label;
    document.body.appendChild(b);
    b.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    void window.fetch("climbos://localhost/rest/v1/rpc/set_campaign_paused");
    return b;
  };

  it("shows a bar and the action after 0.5 s, and what is slow after 3 s", () => {
    render(<PendingActivity />);
    pressAndWait("Pause");
    act(() => vi.advanceTimersByTime(300));
    expect(screen.queryByRole("status")).toBeNull();
    act(() => vi.advanceTimersByTime(400));
    expect(screen.getByRole("progressbar", { name: "Pause…" })).toBeTruthy();
    expect(screen.getByText("Pause…")).toBeTruthy();
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText(/Still waiting for set campaign paused/)).toBeTruthy();
    act(() => {
      resolve(new Response("{}"));
    });
  });

  it("ignores requests nobody started", () => {
    render(<PendingActivity />);
    void window.fetch("climbos://localhost/rest/v1/notifications");
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.queryByRole("status")).toBeNull();
  });
});
