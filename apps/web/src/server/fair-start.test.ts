// What a start writes into a test so that climbOS's own doing doesn't count against it. From the audit of 2026-12-24; the codes are its rows.
import { likelyVisit, untimed } from "@climbos/engine";
import { expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: async () => [], env: () => "https://runner.test", site: () => "https://climbos.test",
}));
const { docChecked } = await import("./doc-start"), { moreChecked } = await import("./more-start"), { subjectShape } = await import("./tests"), { quickLimit } = await import("@/lib/doc-words"), { testCost } = await import("@/lib/more-cost"), { costsOf } = await import("@/lib/costs"), { moreAgain } = await import("@/lib/more-draft"), { docAgain } = await import("@/lib/doc-draft"), { moreTrouble } = await import("@/lib/more-words");

const here = { token: "t", team: "team1" as never }, site = { url: "https://larkfield.example" };
const doc = (fields: Record<string, string>) => docChecked(here, site, subjectShape({ type: "onePager", title: "A", text: "Fresh words", fields })!);

test("a case study and a lead magnet start without a clock, and a one-pager with one (D17)", async () => {
  for (const form of ["caseStudy", "leadMagnet"]) expect((await doc({ form })).subject.fields).toMatchObject({ form, clock: "none" });
  for (const fields of [{ form: "onePager" }, {}]) expect((await doc(fields as Record<string, string>)).subject.fields).not.toHaveProperty("clock");
  await expect(doc({ clock: "none" })).rejects.toThrow("can’t use clock");
  const { subject } = await doc({ form: "caseStudy" });
  expect(docAgain(subject).fields).not.toHaveProperty("clock");
});
test("and what they cost says so before the start", () => {
  const MODEL = "claude-haiku-5-5", use = { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL } as never, costs = costsOf(use);
  expect(testCost(costs, 10, { type: "onePager", form: "caseStudy" })).toEqual(testCost(costs, 10, { type: "deck" }));
  expect(testCost(costs, 10, { type: "onePager", form: "onePager" })).toEqual(testCost(costs, 10, { type: "onePager" }));
  expect([quickLimit("onePager"), quickLimit("onePager", "onePager"), quickLimit("onePager", "leadMagnet"), quickLimit("jobPost", "leadMagnet")]).toEqual([6, 6, 12, 6]);
  expect(likelyVisit({ subject: { type: "onePager", fields: untimed("caseStudy") } })).toEqual(likelyVisit({ subject: { type: "deck" } }));
});
test("a brand voice test gives each reader an order of their own (D21)", async () => {
  const subject = await moreChecked(here, site, subjectShape({ type: "brandVoice", title: "", text: "=== Home ===\nHello there\n=== Terms ===\nWhereas", fields: { company: "Larkfield" } })!);
  expect(subject.fields).toMatchObject({ order: "each", company: "Larkfield" });
  expect(moreAgain(subject).fields).not.toHaveProperty("order");
});
test("the whole video's length is minutes and seconds, or left out (A7)", () => {
  const asked = (length?: string) => moreTrouble({ type: "youtube", title: "Soup", files: [{ mime: "image/png" }], fields: { length } });
  expect([asked(), asked(" "), asked("12:30"), asked("1:02:05")]).toEqual([null, null, null, null]);
  for (const bad of ["12", "12 min", "12:75", "0:00"]) expect(asked(bad)).toBe("Type the whole video’s length in minutes and seconds, such as 12:30.");
});
