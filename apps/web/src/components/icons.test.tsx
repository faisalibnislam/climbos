import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import * as icons from "./icons";

const map = JSON.parse(readFileSync(new URL("../../scripts/fa-icons.map.json", import.meta.url), "utf8")) as { icons: Record<string, string> };
const exported = Object.entries(icons).filter(([name]) => name.startsWith("Icon")) as [string, (p: icons.IconProps) => React.JSX.Element][];

describe("icons (Font Awesome 7 Sharp Regular)", () => {
  it("exports exactly the icons in fa-icons.map.json", () => {
    expect(exported.map(([name]) => name).sort()).toEqual(Object.keys(map.icons).sort());
  });

  it.each(exported)("%s renders a 16px currentColor glyph with a viewBox, hidden from screen readers", (_name, Icon) => {
    const html = renderToStaticMarkup(<Icon />);
    expect(html).toMatch(/^<svg [^>]*viewBox="-?[\d.]+ -?[\d.]+ [\d.]+ [\d.]+"/);
    expect(html).toContain('fill="currentColor"');
    expect(html).toContain('width="16"');
    expect(html).toContain('height="16"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toMatch(/<path d="M[^"]+"/);
    expect(html).not.toMatch(/stroke=/);
  });

  it("passes props through, so size and colour come from the call site", () => {
    const html = renderToStaticMarkup(<icons.IconHome className="size-3.5 text-fg-3" width={14} height={14} data-x="1" />);
    expect(html).toContain('class="size-3.5 text-fg-3"');
    expect(html).toContain('width="14"');
    expect(html).toContain('data-x="1"');
    expect(html).toContain("flex-shrink:0");
  });
});
