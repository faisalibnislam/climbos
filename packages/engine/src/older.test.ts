import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Vercel builds and runs the web app on Node 22, and people open it in browsers of their own. The Mac and the runner have Node 24, so nothing here fails
// by itself when code uses what only that can read: a build on Vercel once did.
const NEWER = /\(\?(?:-[ims]+|[ims]+(?:-[ims]*)?):|RegExp\.escape|Iterator\.from|Promise\.try|\.(?:to|from)(?:Base64|Hex)\(|Math\.sumPrecise|Error\.isError|Float16Array/;
const root = join(import.meta.dirname, "../../..");
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return name === "node_modules" || name === "_generated" ? [] : statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
});

it("uses nothing Node 22 can't read in what the web app loads", () => {
  const dirs = [...readdirSync(join(root, "packages")).map((p) => join(root, "packages", p, "src")), join(root, "apps/web/src")].filter((d) => statSync(d, { throwIfNoEntry: false })?.isDirectory());
  const all = dirs.flatMap(files);
  expect(all.length).toBeGreaterThan(200);
  // A comment may name one.
  const found = all.filter((path) => readFileSync(path, "utf8").split("\n").some((line) => !/^\s*(?:\/\/|\/?\*)/.test(line) && NEWER.test(line)));
  expect(found.map((path) => path.slice(root.length + 1))).toEqual([]);
});
