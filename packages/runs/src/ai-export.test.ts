import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { explanationSchema, howToSchema, narrativeSchema } from "@climbos/plan/ai";
import { ACTION_VERBS } from "../../plan/src/ai/check";
import { adviceSchema } from "../../plan/src/advisor/engine";
import { PLAYBOOKS } from "../../plan/src/advisor/playbooks";
import { RECIPES } from "./recipes";

// The data the Rust AI tasks (src-tauri/src/api/ai/tasks.rs) need from the TypeScript: each answer's JSON Schema as
// the AI SDK sends it (zod's draft-7 input schema, inline, objects closed), the playbooks the advisor may cite, the
// verbs a step may start with, and every recipe's planner spec. Written to ts-data.json; this test fails when the
// file is out of date. Refresh it with CLIMBOS_WRITE_AI_DATA=1.

const FILE = join(__dirname, "../../../apps/mac/src-tauri/src/api/ai/ts-data.json");

function closed(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(closed);
  if (v && typeof v === "object") {
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, closed(x)]));
    if (o.type === "object" && o.additionalProperties === undefined) o.additionalProperties = false;
    return o;
  }
  return v;
}

const schema = (s: z.ZodType) => {
  const { $schema: _drop, ...rest } = z.toJSONSchema(s, { target: "draft-7", io: "input", reused: "inline" }) as Record<string, unknown>;
  return closed(rest);
};

function data() {
  const planners: Record<string, { instructions: string; schema: unknown }> = {};
  for (const [key, r] of [...RECIPES.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (r.planner) planners[key] = { instructions: r.planner.instructions, schema: schema(r.planner.schema) };
  }
  return {
    schemas: { plan_explain: schema(explanationSchema), plan_howto: schema(howToSchema), strategist_brief: schema(narrativeSchema), advisor: schema(adviceSchema) },
    planners,
    playbooks: PLAYBOOKS,
    actionVerbs: [...ACTION_VERBS].sort(),
  };
}

describe("the Rust AI tasks' data", () => {
  it("matches the TypeScript", () => {
    const text = `${JSON.stringify(data(), null, 2)}\n`;
    if (process.env.CLIMBOS_WRITE_AI_DATA === "1") writeFileSync(FILE, text);
    expect(existsSync(FILE), "ts-data.json is missing: run with CLIMBOS_WRITE_AI_DATA=1").toBe(true);
    expect(readFileSync(FILE, "utf8"), "ts-data.json is out of date: run with CLIMBOS_WRITE_AI_DATA=1").toBe(text);
  });
});
