// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { parseQuery, type ParseResult } from "@climbos/leads/search";
import { UIProvider } from "@/components/ui/provider";
import { filtersFromQuery, filtersToQuery, normaliseFilters, type DirectorySearchFilters } from "@/lib/directory-search";
import type { SmartClient } from "@/lib/smart-search";
import { FindSmartBar, isExactKey } from "./smart-bar";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function () {};
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(cleanup);

/** An engine that reads "who run IT" by meaning, as the Mac does. */
const engine: SmartClient = {
  available: true,
  async parse(_ws, page, q) {
    const r: ParseResult = parseQuery(q, { page });
    if (!r.meaning.length) return r;
    const role = r.meaning[0]!;
    return {
      ...r,
      chips: [
        ...r.chips.filter((c) => !role.replaces.includes(c.id)),
        { id: "title_like:x", field: "title_like", values: ["Head of IT", "IT Director", "CIO"], labels: ["Head of IT", "IT Director", "CIO"], summary: role.summary, span: role.span, confidence: 0.9, source: "meaning" },
      ],
      by: ["rule", "meaning"],
    };
  },
  palette: async () => [],
};

function Harness({ start = {}, smart = engine, log }: { start?: DirectorySearchFilters; smart?: SmartClient; log: string[] }) {
  const [filters, setFilters] = useState<DirectorySearchFilters>(start);
  const set = (f: DirectorySearchFilters) => {
    const n = normaliseFilters(f);
    log.push(filtersToQuery(n));
    setFilters(n);
  };
  return (
    <UIProvider>
      <FindSmartBar ws="w" filters={filters} onFilters={set} onCommit={set} smart={smart} />
      <output data-testid="filters">{filtersToQuery(filters)}</output>
    </UIProvider>
  );
}
const current = () => new URLSearchParams(screen.getByTestId("filters").textContent ?? "");

describe("Find's plain-language search", () => {
  it("keeps a pasted email or LinkedIn link whole, for the exact lookup", async () => {
    const user = userEvent.setup();
    render(<Harness log={[]} />);
    const box = screen.getByRole("textbox", { name: /Search people in plain language/ });
    await user.click(box);
    await user.paste("Jane.Doe@acme.com");
    expect(current().get("q")).toBe("Jane.Doe@acme.com");
    expect(current().get("sq")).toBeNull();
    await user.clear(box);
    await user.paste("https://www.linkedin.com/in/jane-doe/");
    expect(current().get("q")).toBe("https://www.linkedin.com/in/jane-doe/");
    expect(isExactKey("VPs of sales in Germany")).toBe(false);
    expect(isExactKey("linkedin.com/company/acme")).toBe(false);
  });

  it("applies the rules' chips as you type, and keeps the rest as keywords", async () => {
    const user = userEvent.setup();
    render(<Harness log={[]} />);
    await user.type(screen.getByRole("textbox", { name: /Search people in plain language/ }), "VPs of sales in Germany called Smith");
    const p = current();
    expect(p.getAll("seniority")).toEqual(["vp"]);
    expect(p.getAll("dept")).toEqual(["sales"]);
    expect(p.getAll("country")).toEqual(["DE"]);
    expect(p.get("q")).toBe("called Smith");
    expect(p.get("sq")).toBe("VPs of sales in Germany called Smith");
  });

  it("swaps the rules' reading of a role for the titles nearest by meaning when the Mac answers", async () => {
    const user = userEvent.setup();
    render(<Harness log={[]} />);
    await user.type(screen.getByRole("textbox", { name: /Search people in plain language/ }), "people who run IT");
    await waitFor(() => expect(current().getAll("title_like")).toEqual(["Head of IT", "IT Director", "CIO"]));
    expect(current().getAll("dept")).toEqual([]);
    expect(screen.getByRole("button", { name: "Edit Title like: IT leadership (3 titles)" })).toBeTruthy();
  });

  it("answers a question with one click, and a removed chip stays removed", async () => {
    const user = userEvent.setup();
    render(<Harness log={[]} smart={{ ...engine, available: false }} />);
    await user.type(screen.getByRole("textbox", { name: /Search people in plain language/ }), "marketing in France");
    expect(current().get("q")).toBe("marketing");
    const ask = screen.getByRole("group", { name: /Did you mean department = Marketing/ });
    await user.click(within(ask).getByRole("button", { name: "Department: Marketing" }));
    expect(current().getAll("dept")).toEqual(["marketing"]);
    expect(current().get("q")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Remove Country: France" }));
    expect(current().getAll("country")).toEqual([]);
    expect(screen.queryByRole("button", { name: /Country: France/ })).toBeNull();
  });

  it("opens a saved search exactly as saved, without reading it again", () => {
    const saved = filtersFromQuery("seniority=director&country=FR&sq=directors+in+France&sc=" + encodeURIComponent(JSON.stringify([{ f: "seniority", v: ["director"], l: ["Director"] }, { f: "country", v: ["FR"], l: ["France"] }])));
    // The saved search has the country removed by hand since: its chip doesn't show.
    const edited = normaliseFilters({ ...saved, person: { ...saved.person, countries: undefined } });
    const log: string[] = [];
    render(<Harness start={edited} log={log} />);
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("directors in France");
    expect(screen.getByRole("button", { name: "Edit Seniority: Director" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Country/ })).toBeNull();
    expect(log).toEqual([]);
  });
});
