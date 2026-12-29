// The combined page of an audience test with a team's own branding. Without a look it is the page it always was, byte for byte.
import { createHash } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import type { Brand, Run } from "@climbos/engine";
import type { Part } from "@/lib/study";
import { studyHtml } from "./study-html";

vi.mock("server-only", () => ({}));
const { run } = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const parts: Part[] = [{ name: "Students", set: "students", uuid: "a", run }, { name: "Parents", set: "parents", uuid: "b", run: { ...run, visits: run.visits.slice(0, 6) } }];
const page = (brand: Brand | null) => studyHtml(parts, { host: "larkmoor.example", weight: "equal", matching: null, brand, date: "2026-12-01T09:00:00Z" });
const brand: Brand = { company: "Airly & Co", color: "#ffe066", website: "airly.example", footer: "Airly, since 2019" }, LOGO = "data:image/png;base64,bG9nbw==";
const mark = (html: string) => createHash("sha256").update(html).digest("hex").slice(0, 16);

describe("a team without a look", () => {
  test("gets today's page", () => { expect([null, brand, { ...brand, logo: LOGO }, { ...brand, footer: "" }].map(page).map(mark).join(" ")).toMatchInlineSnapshot(`"ef1b1d52268cb656 3362998d9b9be574 2c733bd52e053ff3 6803a3eb6a1f54c0"`); });
});
