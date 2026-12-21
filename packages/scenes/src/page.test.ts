import { describe, expect, it } from "vitest";
import type { Subject } from "@climbos/engine";
import { scene } from "./index.ts";

const subject = (over: Partial<Subject> = {}): Subject => ({ type: "page", title: "A page", files: [], fields: {}, ...over });
const png = (n: number) => ({ name: `page-${n}.png`, mime: "image/png", bytes: new Uint8Array([n]) });

describe("page scene", () => {
  it("shows pasted text as text, never as markup", () => {
    const s = scene(subject({ text: "Hello <script>alert(1)</script>\n\nSecond" }), [], "desktop");
    expect(s.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(s.html).not.toContain("<script");
    expect(s.html.match(/<p>/g)?.length).toBe(2);
  });
  it("shows page images in order", () => {
    const s = scene(subject({ files: [{ name: "a.pdf", mime: "application/pdf", size: 1, asset: "x" }] }), [png(1), png(2), png(3)], "desktop");
    const srcs = [...s.html.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]);
    expect(srcs).toEqual(["/f/page-1.png", "/f/page-2.png", "/f/page-3.png"]);
    expect([...s.files.keys()]).toEqual(["/f/page-1.png", "/f/page-2.png", "/f/page-3.png"]);
  });
  it("stops at 30 pages and says so", () => {
    const s = scene(subject(), Array.from({ length: 40 }, (_, i) => png(i + 1)), "desktop");
    expect(s.html.match(/<img /g)?.length).toBe(30);
    expect(s.html).toContain("Pages 31 to 40 aren't shown.");
    expect(s.files.size).toBe(30);
  });
  it("shows a plain block for a missing file", () => {
    const s = scene(subject({ files: [{ name: "gone.pdf", mime: "application/pdf", size: 1, asset: "x" }] }), [], "desktop");
    expect(s.html).toContain("This file is missing");
  });
  it("phone scene fits the viewport", () => {
    const s = scene(subject({ text: "Hi" }), [png(1)], "phone");
    expect(s.html).toContain('<meta name="viewport" content="width=device-width">');
    const widths = [...s.html.matchAll(/(?<!max-)width:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(widths.every((w) => w <= 390)).toBe(true);
    expect(s.html).not.toContain("<script");
  });
});
