// Every default model id must be one the installed AI SDK packages know. The
// type assertions fail `pnpm typecheck` when an id isn't in a provider's
// model id union; the runtime test reads the installed type definitions, so it
// also fails under vitest alone.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { createAnthropic } from "@ai-sdk/anthropic";
import type { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { createOpenAI } from "@ai-sdk/openai";
import type { createGateway } from "ai";
import { describe, expect, it } from "vitest";
import { DEFAULT_MODELS } from "./models";

/** The literal ids in a model id type, without its `string & {}` escape hatch. */
type Known<T> = T extends string ? (string extends T ? never : T) : never;
type IdOf<F extends (...args: never[]) => (id: never) => unknown> = Known<Parameters<ReturnType<F>>[0]>;

type Ids<P extends keyof typeof DEFAULT_MODELS> = (typeof DEFAULT_MODELS)[P][keyof (typeof DEFAULT_MODELS)[P]];
// Compile-time: each default id is a member of the installed package's union.
const anthropicIds: IdOf<typeof createAnthropic>[] = Object.values(DEFAULT_MODELS.anthropic) satisfies Ids<"anthropic">[];
const openaiIds: IdOf<typeof createOpenAI>[] = Object.values(DEFAULT_MODELS.openai) satisfies Ids<"openai">[];
const googleIds: IdOf<typeof createGoogleGenerativeAI>[] = Object.values(DEFAULT_MODELS.google) satisfies Ids<"google">[];
// The gateway's union is GatewayModelId; `ai` re-exports createGateway, so it is read from there.
const gatewayIds: IdOf<typeof createGateway>[] = Object.values(DEFAULT_MODELS.gateway) satisfies Ids<"gateway">[];

const require = createRequire(import.meta.url);

/** The installed package's type definitions. @ai-sdk/gateway comes through the `ai` package. */
function typesOf(pkg: string): string {
  const from = pkg === "@ai-sdk/gateway" ? createRequire(require.resolve("ai")) : require;
  return readFileSync(join(dirname(from.resolve(pkg)), "index.d.ts"), "utf8");
}

describe("default model ids", () => {
  it.each([
    ["@ai-sdk/anthropic", anthropicIds],
    ["@ai-sdk/openai", openaiIds],
    ["@ai-sdk/google", googleIds],
    ["@ai-sdk/gateway", gatewayIds],
  ] as const)("are all in %s's model list", (pkg, ids) => {
    const types = typesOf(pkg);
    for (const id of ids) expect(types, `${pkg} doesn't list ${id}`).toMatch(new RegExp(`["']${id.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}["']`));
  });

  it("uses the gateway's dotted spelling for Claude", () => {
    expect(DEFAULT_MODELS.gateway).toEqual({ rewrite: "anthropic/claude-haiku-5.5", analysis: "anthropic/claude-sonnet-5.5" });
  });
});
