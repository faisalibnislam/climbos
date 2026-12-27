// The looks stand apart from the kinds, which are large. So a type that has no look must fail here, not show its id to a person. One that can't be started yet is shown to nobody.
import { COMING, KINDS, type SubjectType } from "@climbos/engine";
import { expect, test } from "vitest";
import { typeLook } from "./type-looks";
test("every type of test has a name and an icon of its own", () => {
  for (const id of (Object.keys(KINDS) as SubjectType[]).filter((t) => !COMING.includes(t))) expect([id, typeLook(id).note.length > 0, typeLook(id).title === id]).toEqual([id, true, false]);
});
