// December audit #35: the sequence editor shows merge fields and word choices as readable chips,
// and the stored text never changes because of it.
import { describe, expect, it } from "vitest";
import { renderTemplate } from "@climbos/leads/outreach";
import { spin } from "@climbos/outreach";
import { hasTokens, joinSegments, mergeRaw, spinRaw, splitTokens, tokenLabel } from "./merge-tokens";

const label = (t: string) => splitTokens(t).map((s) => (s.kind === "text" ? s.raw : `[${tokenLabel(s)}]`)).join("");

describe("merge field and word choice chips", () => {
  it("never changes a character of the stored text", () => {
    for (const t of [
      "Hi {{first_name|there}},\n\n{Hope you're well|Hope all is good}.",
      "Quick question for {{ company | your team }}",
      "{{first_name}} {{unknown_thing|x}} {a|b|c} {{{x|y}}} {not spintax} {nested {a|b}|c} }{ {|}",
      "",
      "plain text only",
      "{{first_name|there}",
    ]) {
      expect(joinSegments(splitTokens(t))).toBe(t);
    }
  });

  it("reads like the email: the field's name, its fallback, the words that vary", () => {
    expect(label("Hi {{first_name|there}},")).toBe("Hi [First name, or “there”],");
    expect(label("{{ company | your team }}")).toBe("[Company, or “your team”]");
    expect(label("{{title}} at {{city}}")).toBe("[Job title] at [City]");
    expect(label("{Hi|Hello|} Ada")).toBe("[One of: Hi / Hello / (nothing)] Ada");
    expect(label("{{custom_field}}")).toBe("[custom_field]");
  });

  it("finds the same tokens the sender fills in", () => {
    // Merge fields: what the chips call a field is what renderTemplate fills.
    const t = "Hi {{first_name|there}} from {{ company }}";
    const merges = splitTokens(t).filter((s) => s.kind === "merge");
    expect(merges.map((s) => s.kind === "merge" && [s.name, s.fallback])).toEqual([
      ["first_name", "there"],
      ["company", null],
    ]);
    expect(renderTemplate(t, { first_name: "Ada", company: "Acme" }).text).toBe("Hi Ada from Acme");
    // Word choices: the sender picks one of exactly the options the chip lists.
    const s = splitTokens("{Hi|Hello} there").find((x) => x.kind === "spin");
    expect(s && s.kind === "spin" && s.options).toEqual(["Hi", "Hello"]);
    expect(["Hi there", "Hello there"]).toContain(spin("{Hi|Hello} there", "seed"));
    // Braces that are part of a merge field, or that hold no "|", stay text.
    expect(splitTokens("{{{a|b}}}").every((x) => x.kind !== "spin")).toBe(true);
    expect(hasTokens("{plain}")).toBe(false);
    expect(hasTokens("{a|b}")).toBe(true);
  });

  it("writes edits back as the same syntax", () => {
    expect(mergeRaw("first_name", "  there ")).toBe("{{first_name|there}}");
    expect(mergeRaw("company", "")).toBe("{{company}}");
    expect(mergeRaw("company", "a {b|c}")).toBe("{{company|a bc}}");
    expect(spinRaw(["Hi", "Hello"])).toBe("{Hi|Hello}");
    expect(spinRaw(["Hi"])).toBe("{Hi|}");
    expect(spinRaw(["a|b", "{c}"])).toBe("{ab|c}");
  });
});
