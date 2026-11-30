import { describe, expect, it } from "vitest";
import { hasMissing, journeyValues, mergeParts, mergeText } from "./merge-fields";

describe("merge fields", () => {
  it("fills journey and outreach codes for the sample recipient", () => {
    const parts = mergeParts("Hi {{firstName}}, thanks from {{ business }}.", journeyValues({ name: "Ada Lovelace" }, "Acme", null));
    expect(parts).toEqual([
      { kind: "text", text: "Hi " },
      { kind: "field", name: "firstName", label: "First name", value: "Ada" },
      { kind: "text", text: ", thanks from " },
      { kind: "field", name: "business", label: "Business name", value: "Acme" },
      { kind: "text", text: "." },
    ]);
    expect(mergeText(mergeParts("Hello {{ first_name | there }} at {{company}}", { company: "Babbage Ltd" }))).toBe("Hello there at Babbage Ltd");
  });

  it("turns the old friendly [First name] into a field, and keeps other brackets as text", () => {
    const parts = mergeParts("Dear [First name], see [note].", { firstName: "Sam" });
    expect(parts.filter((p) => p.kind === "field")).toEqual([{ kind: "field", name: "firstName", label: "First name", value: "Sam" }]);
    expect(mergeText(parts)).toBe("Dear Sam, see [note].");
  });

  it("shows the field's name when the sample has no value", () => {
    const parts = mergeParts("Visit {{link}}", journeyValues(null, "Acme", null));
    expect(hasMissing(parts)).toBe(true);
    expect(mergeText(parts)).toBe("Visit Your link");
  });
});
