// What Claude costs climbOS, and how a credit is made up from it, is the owner's business. Everything a browser downloads can be read by anyone, so the pages get finished amounts.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const src = join(import.meta.dirname, ".."), files = (at: string): string[] => readdirSync(at).flatMap((n) => { const p = join(at, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) && !/\.test\./.test(n) ? [p] : []; });
/** Only the server runs these. */
const SERVER = [/^server\//, /^lib\/costs\.ts$/, /^site\/prices\.ts$/, /^site\/made\/credits\.ts$/, /^app\/api\//];
const names = (text: string, from: string) => [...text.matchAll(new RegExp(`import (type )?(?:\\{([^}]*)\\}|\\w+)[^;]*from "${from}"`, "g"))].flatMap(([, type, list]) => (type ? [] : (list ?? "").split(",").map((n) => n.trim()).filter((n) => n && !n.startsWith("type "))));

test("no page's code knows Claude's prices or what goes into a credit", () => {
  const found = files(src).map((p) => ({ at: p.slice(src.length + 1), text: readFileSync(p, "utf8") })).filter(({ at }) => !SERVER.some((r) => r.test(at))).flatMap(({ at, text }) => [
    ...names(text, "@/lib/costs"), ...names(text, "\\./costs"),
    ...names(text, "@climbos/cloud/money").filter((n) => ["charge", "inCredit", "SERVER", "MODELS", "costOf", "priceOf", "cost", "listening", "heldFor", "LISTENERS", "setAside", "likelyHeard", "creditsOf", "feeOf", "madeOf", "ABROAD", "PROFIT"].includes(n)),
    ...names(text, "@climbos/engine").filter((n) => /^(priceOf|dollars|perVisitor|estimate\w*)\b/.test(n)),
  ].map((n) => `${at}: ${n}`));
  expect(found).toEqual([]);
});
