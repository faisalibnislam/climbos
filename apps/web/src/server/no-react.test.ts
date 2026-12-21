// Nothing the server imports may use React: tests and the type check pass, but every page then fails. This follows the imports of
// every file here through apps/web/src. Types are left out, since they are gone once it is built.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const src = fileURLToPath(new URL("..", import.meta.url)), here = path.join(src, "server");
const IMPORT = /^\s*(?:import|export)\s+(type\s+)?([^;]*?)\s*from\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm;
/** What a file imports when it runs. */
function importsOf(code: string): string[] {
  return [...code.matchAll(IMPORT)].flatMap(([, type, names, from, bare, later]) => {
    const onlyTypes = /^\{[^}]*\}$/.test(names ?? "") && names!.slice(1, -1).split(",").every((n) => !n.trim() || /^\s*type\s/.test(n));
    return type || onlyTypes ? [] : [(from ?? bare ?? later)!];
  });
}
/** The file an import of ours names, or null for a package. */
function fileOf(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? path.join(src, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null;
  const found = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((e) => base + e).find((p) => existsSync(p) && statSync(p).isFile());
  if (!found) throw new Error(`${path.relative(src, from)} imports ${spec}, which isn't there.`);
  return found;
}
const REACT = /^react(?:$|\/)|^react-dom(?:$|\/)/, CLIENT = /^\s*(?:\/\/[^\n]*\n\s*)*["']use client["']/;
/** Every way from these files to React, as the files on the way. */
function reaches(start: string[]): string[] {
  const from = new Map<string, string | null>(start.map((f) => [f, null])), line = [...start], bad: string[] = [];
  const way = (f: string) => { const on: string[] = []; for (let at: string | null = f; at; at = from.get(at) ?? null) on.unshift(path.relative(src, at)); return on.join(" → "); };
  for (let f = line.pop(); f; f = line.pop()) {
    const code = readFileSync(f, "utf8");
    if (f.endsWith(".tsx") || CLIENT.test(code)) bad.push(way(f));
    for (const spec of importsOf(code)) {
      if (REACT.test(spec)) { bad.push(`${way(f)} → ${spec}`); continue; }
      const next = /\.(?:json|css)$/.test(spec) ? null : fileOf(f, spec);
      if (next && !from.has(next)) { from.set(next, f); line.push(next); }
    }
  }
  return bad;
}
const filesIn = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesIn(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));

test("no server file reaches React", () => {
  const files = filesIn(here);
  expect(files.length).toBeGreaterThan(15);
  expect(reaches(files)).toEqual([]);
});

test("the check finds React behind another file, a client file and a component, and leaves types out", () => {
  expect(reaches([path.join(src, "lib/test-types.ts")]).length).toBeGreaterThan(0);
  expect(reaches([path.join(src, "screens/study-summary.tsx")])).toContain("screens/study-summary.tsx");
  expect(importsOf('import type { A } from "react";\nimport { type B } from "react";\nexport type { C } from "./c";\nimport { type D, e } from "./e";\nimport "./f";\nexport * from "./g";\nconst h = await import("./h");')).toEqual(["./e", "./f", "./g", "./h"]);
});
