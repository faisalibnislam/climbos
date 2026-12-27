// What a test without a name is called: the kinds' own words, for every type and form there is.
import { expect, test } from "vitest";
import * as E from "./index.ts";

const FORMS: Partial<Record<E.SubjectType, readonly string[]>> = { ...E.WORK_FORMS, ...E.MEDIA_FORMS, look: E.LOOK_FORMS, idea: ["idea", "pricing"], shelf: ["packaging", "listing", "local"] };
const noun = (type: E.SubjectType, form: string) => E.kindOf({ subject: { type, title: "", files: [], fields: form ? { form } : {} } as unknown as E.Subject }).noun;
/** Said in another way than the study says it, because “your name” is the reader's own and nobody calls their brand voice a set of pieces. */
const OTHER: Record<string, string> = { "look name": "new name", "brandVoice ": "brand voice" };

test.each((Object.keys(E.KINDS) as E.SubjectType[]).filter((t) => t !== "website").flatMap((t) => (FORMS[t] ?? [""]).map((f) => [t, f] as const)))("%s %s is called what its kind is called", (type, form) => {
  expect(E.itself(type, form)).toBe(OTHER[`${type} ${form}`] ?? noun(type, form));
});
test("a form nobody wrote down never turns a poster into a logo", () => {
  expect([E.itself("look"), E.itself("spoken"), E.itself("story", "saga"), E.itself("idea"), E.itself("something new")]).toEqual(["quick look", "recording", "story", "idea", "test"]);
});
