// What the server wants the person to know about the test just started, shown on the page the start leads to.
import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { noteStart, StartNoteBar, startNote } from "./start-note";

const SAID = "climbOS couldn’t reuse the earlier test’s results page, so this test shows a different one.";
const on = (path: string) => renderToStaticMarkup(<StartNoteBar path={path} />);

describe("the note after a start", () => {
  test("is shown on the page the start leads to, with a way to put it away, and nowhere else", () => {
    noteStart({ note: SAID }, "/app/tests/abc");
    expect(on("/app/tests/abc")).toContain(SAID);
    expect(on("/app/tests/abc")).toContain(">Dismiss<");
    expect(on("/app/tests/abc")).toContain('role="status"');
    expect(on("/app")).toBe("");
  });

  test("a start with nothing to say clears the last note", () => {
    noteStart({ note: SAID }, "/app/tests/abc");
    noteStart({}, "/app/tests/def");
    expect(startNote.now).toBeNull();
    noteStart(null, "/app/schedules");
    expect(on("/app/schedules")).toBe("");
  });
});
