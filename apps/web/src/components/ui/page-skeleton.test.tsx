// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PageSkeleton } from "./page";

afterEach(cleanup);

describe("PageSkeleton", () => {
  it("shows the title, a progress bar and what's loading", () => {
    render(<PageSkeleton title="Ads" label="Loading your ads and spend" />);
    expect(screen.getByText("Ads")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Loading your ads and spend" })).toBeTruthy();
    expect(screen.getByText("Loading your ads and spend")).toBeTruthy();
  });

  it("leaves the header to the section above it", () => {
    const { container } = render(<PageSkeleton header={false} label="Loading people" />);
    expect(container.querySelector(".border-b.pt-6")).toBeNull();
    expect(screen.getByRole("progressbar", { name: "Loading people" })).toBeTruthy();
  });
});
