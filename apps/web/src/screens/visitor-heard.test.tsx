// The replay of a person who uses a screen reader shows what it read out, and says they didn't see the screen.
import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Step } from "@climbos/engine";
import { Heard } from "./visitor-player";

const step = (heard?: string) => ({ index: 0, act: { comment: "Hm" }, heard } as unknown as Step);
describe("what the screen reader read", () => {
  test("is shown as text, never as HTML", () => {
    const html = renderToStaticMarkup(<Heard step={step("Page: “Home”.\n1 link “<b>Pricing</b>”")} />);
    expect(html).toContain("What the screen reader read");
    expect(html).toContain("They didn’t see this screen.");
    expect(html).toContain("&lt;b&gt;Pricing&lt;/b&gt;");
    expect(html).not.toContain("<b>");
  });
  test("isn't there for anyone else", () => { expect(renderToStaticMarkup(<Heard step={step()} />)).toBe(""); expect(renderToStaticMarkup(<Heard step={undefined} />)).toBe(""); });
});
