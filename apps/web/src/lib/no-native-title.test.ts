import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// The owner's no-native-browser-UI rule, checked statically (G42): a `title=` on a plain element shows the browser's
// own tooltip, so the interface uses climbOS's Tooltip instead. Component props named `title` (headings, dialogs,
// progress bars) are fine, and so are an iframe's title (its accessible name, never shown) and SVG <title>.
// click-probe.js checks the rendered pages for the same thing.
const root = join(__dirname, "..");
const ALLOWED = new Set(["iframe", "svg", "title"]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "node_modules" ? [] : files(p);
    return p.endsWith(".tsx") && !p.endsWith(".test.tsx") ? [p] : [];
  });
}

function nativeTitles(path: string): string[] {
  const src = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = n.tagName.getText(src);
      if (/^[a-z]/.test(tag) && !tag.includes(".") && !ALLOWED.has(tag)) {
        for (const a of n.attributes.properties) {
          if (ts.isJsxAttribute(a) && a.name.getText(src) === "title") {
            out.push(`${relative(root, path)}:${src.getLineAndCharacterOfPosition(a.getStart()).line + 1} <${tag} title=…>`);
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return out;
}

describe("no native tooltips", () => {
  it("no plain element in the interface has a title= attribute", () => {
    expect(files(root).flatMap(nativeTitles)).toEqual([]);
  });
});
