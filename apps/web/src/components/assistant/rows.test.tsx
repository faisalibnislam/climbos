// @vitest-environment jsdom
// The shared hook list pages use: visible and selected rows reach the assistant's page context, and leaving forgets them.
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ usePathname: () => "/app/acme/leads/signals", useSearchParams: () => new URLSearchParams() }));
import { currentPageContext, pageText } from "@/lib/assistant/page-context";
import { AssistantRows } from "./rows";

afterEach(() => cleanup());

describe("AssistantRows", () => {
  it("publishes the page's rows, and forgets them when the page goes", () => {
    const { rerender, unmount } = render(<AssistantRows type="signal" visible={["s1", "s2", "s3"]} />);
    expect(currentPageContext("/app/acme/leads/signals").visible).toEqual({ type: "signal", ids: ["s1", "s2", "s3"] });
    rerender(<AssistantRows type="signal" visible={["s1", "s2", "s3"]} selected={["s2"]} />);
    expect(pageText(currentPageContext("/app/acme/leads/signals"))).toContain("Selected: 1 signal: s2");
    unmount();
    expect(currentPageContext("/app/acme/leads/signals").visible).toBeNull();
  });
});
