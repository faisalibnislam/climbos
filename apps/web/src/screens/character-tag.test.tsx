// The tag beside a person who acted out of character in a report's replay.
import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CharacterTag } from "./character-tag";

describe("the out of character tag", () => {
  test("says so, and carries the reason", () => {
    const out = renderToStaticMarkup(<CharacterTag why="Trusts easily, but left over trust." />);
    expect(out).toContain("Out of character");
    expect(out).toContain("Trusts easily, but left over trust.");
  });
});
