import { describe, expect, it } from "vitest";
import { actionsModule, asIsNames, exportedNames, isUseServer, swapReactCache } from "./build-helpers";

describe("desktop build helpers", () => {
  it("reads a module's exported names", () => {
    const code = `"use server";\nexport async function a() {}\nexport const b = async () => {};\nexport function* c() {}\nconst d = 1, e = 2;\nexport { d, e as f, type G };`;
    expect(exportedNames(code).sort()).toEqual(["a", "b", "c", "d", "f"]);
  });

  it("spots the use server directive after comments only", () => {
    expect(isUseServer(`// actions\n/* more */\n"use server";\nexport async function a() {}`)).toBe(true);
    expect(isUseServer(`import x from "y";\n"use server";`)).toBe(false);
    expect(isUseServer(`"use client";`)).toBe(false);
  });

  it("reads DESKTOP_AS_IS", () => {
    expect(asIsNames(`export const DESKTOP_AS_IS = ["one", 'two'] as const;`)).toEqual(["one", "two"]);
    expect(asIsNames(`export async function one() {}`)).toEqual([]);
  });

  it("builds the replacement module: twin, as is, or not converted", () => {
    const out = actionsModule({
      file: "/src/app/x-actions.ts",
      rel: "app/x-actions.ts",
      code: `"use server";\nexport async function moved() {}\nexport async function same() {}\nexport async function later() {}`,
      twin: "/src/app/x-actions.desktop.ts",
      twinCode: `export const DESKTOP_AS_IS = ["same"];\nexport async function moved() {}`,
    });
    expect(out).toContain(`import { moved as __twin_moved } from "/src/app/x-actions.desktop.ts";`);
    expect(out).toContain(`export const moved = desktopAction(__twin_moved);`);
    expect(out).toContain(`import { same as __orig_same } from "/src/app/x-actions.ts?climbos-original";`);
    expect(out).toContain(`export const same = desktopAction(__orig_same);`);
    expect(out).toContain(`export const later = notConverted("app/x-actions.ts", "later");`);
    expect(out).not.toContain("DESKTOP_AS_IS");
  });

  it("swaps React's cache() for the desktop cache", () => {
    expect(swapReactCache(`import { cache } from "react";\nexport const f = cache(async () => 1);`)).toBe(`import { cache } from "@/desktop/data/cache";\nexport const f = cache(async () => 1);`);
    expect(swapReactCache(`import { Suspense, cache, use } from "react";`)).toBe(`import { Suspense, use } from "react";import { cache } from "@/desktop/data/cache";`);
    expect(swapReactCache(`import { cacheLife } from "react";`)).toBeNull();
    expect(swapReactCache(`import { useState } from "react";`)).toBeNull();
  });
});
