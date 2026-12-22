// The two questions the release check asks about connected accounts. The real cloud is never asked here.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { pretendOff, tableComplete } from "../../../scripts/connections-check.mjs";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const FILES = ["connections", "gmail", "googleAds", "meta", "origins"], table = read("../table.ts");
const functions: Record<string, string> = Object.fromEntries(FILES.map((f) => [f, read(`../convex/${f}.ts`)]));
const missing = '\x1b[31m✖\x1b[39m Environment variable "CONNECT_FAKE" not found (on prod deployment dynamic-jellyfish-88)\n';
const asked = (answer: { ok: boolean; out: string }) => {
  const calls: { cmd: string; args: string[] }[] = [];
  return { calls, run: async (cmd: string, args: string[]) => { calls.push({ cmd, args }); return answer; } };
};

test("every function of the five files the site calls is in the table as it stands", () => {
  expect(tableComplete(functions, table)).toEqual({ ok: true, out: "" });
});

test("a function missing from the table fails, by name, in each of the five files", () => {
  const listed = [...table.matchAll(/"((?:connections|gmail|googleAds|meta|origins)\.\w+)": \[[^\]]*\],?/g)];
  expect(new Set(listed.map((m) => m[1]!.split(".")[0]))).toEqual(new Set(FILES));
  for (const [line, name] of listed) {
    const r = tableComplete(functions, table.replace(line, ""));
    expect(r.ok, name).toBe(false);
    expect(r.out).toContain(`${name} `);
  }
});

test("a new function fails until someone decides who may call it", () => {
  for (const f of FILES) {
    const r = tableComplete({ ...functions, [f]: `${functions[f]}\nexport const peek = internalQuery({});` }, table);
    expect(r.ok).toBe(false);
    expect(r.out).toContain(`${f}.peek `);
  }
});

test("a line that is commented out, or points at another function, doesn’t count", () => {
  expect(tableComplete(functions, table.replace(/^(.*"connections\.on":)/m, "// $1")).ok).toBe(false);
  expect(tableComplete(functions, table.replace("i.connections.list]", "i.connections.on]")).ok).toBe(false);
});

test("a function only the cloud calls fails when it is in the table", () => {
  for (const [f, name] of [["connections", "use"], ["googleAds", "count"], ["meta", "count"], ["origins", "rest"]]) {
    const r = tableComplete(functions, `${table}\nexport const more = { "${f}.${name}": ["mutation", i.${f}.${name}] };`);
    expect(r.ok).toBe(false);
    expect(r.out).toContain(`${f}.${name} `);
  }
});

test("finding no functions at all is a failure, not a pass", () => {
  for (const f of FILES) expect(tableComplete({ ...functions, [f]: "" }, table).ok).toBe(false);
});

test("production is asked for one setting by name, and passes when it isn’t there", async () => {
  const { calls, run } = asked({ ok: true, out: missing });
  expect(await pretendOff(run)).toEqual({ ok: true, out: "" });
  expect(calls).toEqual([{ cmd: "npx", args: ["convex", "env", "get", "CONNECT_FAKE", "--deployment", "dynamic-jellyfish-88"] }]);
});

test("any value fails, even 0 or nothing, and is never printed", async () => {
  for (const value of ["1", "0", "", "something-secret"]) {
    const r = await pretendOff(asked({ ok: true, out: `${value}\n` }).run);
    expect(r.ok).toBe(false);
    expect(r.out).toContain("CONNECT_FAKE is set");
    if (value.length > 1) expect(r.out).not.toContain(value);
  }
});

test("not being able to ask is a failure that says so", async () => {
  const r = await pretendOff(asked({ ok: false, out: "✖ You don’t have access to the selected project." }).run);
  expect(r.ok).toBe(false);
  expect(r.out).toContain("couldn’t be asked");
  expect(r.out).toContain("You don’t have access");
  // The words for a missing setting don't count when the command itself failed.
  expect((await pretendOff(asked({ ok: false, out: missing }).run)).ok).toBe(false);
});
