// @vitest-environment jsdom
// Admin › Data sources: the search box filters rows as you type, hides sections with no match, counts what's
// left per section in the navigation, shows an empty state with a way to clear, and the navigation jumps.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SourcesFilter, matches } from "./sources-filter";

afterEach(cleanup);

const page = () =>
  render(
    <SourcesFilter nav={[{ id: "s-paid", label: "Pay-per-use providers" }, { id: "s-free", label: "Free sources" }]}>
      <div id="s-paid" data-filter-section>
        <ul>
          <li data-filter-text="DataForSEO traffic keyword estimates Needs a key">DataForSEO</li>
          <li data-filter-text="Hunter email verifier Needs a key">Hunter</li>
        </ul>
      </div>
      <div id="s-free" data-filter-section>
        <ul>
          <li data-filter-text="TED tenders EU On">TED tenders</li>
        </ul>
      </div>
    </SourcesFilter>,
  );

const shown = (text: string) => (screen.getByText(text).closest("li") as HTMLElement).style.display !== "none";
const section = (id: string) => (document.getElementById(id) as HTMLElement).style.display !== "none";

describe("Data sources search and navigation", () => {
  it("matches every typed word, in any order and case", () => {
    expect(matches("Hunter email verifier Needs a key", "needs KEY hunter")).toBe(true);
    expect(matches("Hunter email verifier", "tenders")).toBe(false);
    expect(matches("anything", "   ")).toBe(true);
  });

  it("filters rows, hides empty sections and counts matches per section", () => {
    page();
    expect(screen.getByRole("button", { name: /Pay-per-use providers 2/ })).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search data sources" }), { target: { value: "needs a key" } });
    expect(shown("DataForSEO")).toBe(true);
    expect(shown("Hunter")).toBe(true);
    expect(section("s-free")).toBe(false);
    expect(screen.getByText("2 matches")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Free sources 0/ }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByRole("searchbox", { name: "Search data sources" }), { target: { value: "tenders" } });
    expect(shown("TED tenders")).toBe(true);
    expect(section("s-paid")).toBe(false);
    expect(screen.getByText("1 match")).toBeTruthy();
  });

  it("shows an empty state that clears the search, and Escape clears too", () => {
    page();
    const box = screen.getByRole("searchbox", { name: "Search data sources" }) as HTMLInputElement;
    fireEvent.change(box, { target: { value: "nothing like this" } });
    expect(screen.getByText(/No sources match/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear the search" }));
    expect(box.value).toBe("");
    expect(section("s-paid") && section("s-free")).toBe(true);

    fireEvent.change(box, { target: { value: "ted" } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box.value).toBe("");
  });

  it("jumps to a section from the navigation", () => {
    page();
    const target = document.getElementById("s-free") as HTMLElement;
    const scroll = vi.fn();
    target.scrollIntoView = scroll;
    fireEvent.click(screen.getByRole("button", { name: /Free sources/ }));
    expect(scroll).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    expect(screen.getByRole("button", { name: /Free sources/ }).getAttribute("aria-current")).toBe("true");
  });
});
