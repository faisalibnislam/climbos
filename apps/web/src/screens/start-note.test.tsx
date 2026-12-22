// What the server wants the person to know about the test just started, shown on the page the start leads to.
import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ConnectNoteBar, noteStart, StartNoteBar, startNote } from "./start-note";
import { PROBLEMS } from "@/lib/connect";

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

describe("the note when connecting an account ended while the person was on another screen", () => {
  const teams = [{ id: "t1", name: "Ann’s team" }, { id: "t2", name: "Larkfield" }];
  const says = (q: string, path = "/app/visitors", read = false) => renderToStaticMarkup(<ConnectNoteBar path={path} ended={new URLSearchParams(q)} read={read} team="t1" teams={teams} />);
  test("it says what the Accounts page would say", () => {
    expect(says("connected=gmail&team=t1")).toMatch(/role="status".*Gmail is connected\..*Dismiss/);
    expect(says("connected=meta&team=t2")).toContain("Meta is connected in Larkfield, the team you started from.");
    expect(says("problem=cancelled")).toMatch(/role="status"/);
    expect(says("problem=provider")).toMatch(/role="alert"/);
    for (const [code, said] of Object.entries(PROBLEMS)) expect(says(`problem=${code}`), code).toContain(said.replace("listed below", "listed in Settings, Connections"));
    for (const code of ["expired", "offline"]) expect(says(`problem=${code}`)).not.toContain("below");
  });
  test("not on the Accounts page, not once it was read there, and never words from elsewhere", () => {
    expect(says("problem=cancelled", "/app/settings/accounts")).toBe("");
    expect(says("problem=cancelled", "/app/visitors", true)).toBe("");
    for (const q of ["", "problem=<b>", "problem=toString", "connected=toString"]) expect(says(q)).toBe("");
    expect(renderToStaticMarkup(<ConnectNoteBar path="/app" ended={null} read={false} team="t1" teams={teams} />)).toBe("");
  });
});
