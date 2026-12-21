// The Projects page's tile for readers against real results: its caveat fits one line, beside three other tiles.
import { describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("server-only", () => ({}));

describe("the readers and real results tile", () => {
  test("says it is no forecast in one short line", async () => {
    const { AGREEMENT_NOTE, Tile } = await import("./projects");
    expect(AGREEMENT_NOTE).toBe("Simulated, not a forecast");
    const out = renderToStaticMarkup(<Tile label="Readers and real results" note={AGREEMENT_NOTE}>3 of 4</Tile>);
    expect(out).toMatch(/class="[^"]*truncate[^"]*">Simulated, not a forecast</);
  });
});
