import { describe, expect, it } from "vitest";
import { toFriendly, toTokens } from "./personal-details";

describe("journey personal details", () => {
  it("shows codes as friendly labels and turns them back", () => {
    const stored = "Hi {{firstName}}, thanks for choosing {{ business }}. {{link}}";
    const shown = toFriendly(stored);
    expect(shown).toBe("Hi [First name], thanks for choosing [Business name]. [Your link]");
    expect(toTokens(shown)).toBe("Hi {{firstName}}, thanks for choosing {{business}}. {{link}}");
  });
  it("leaves other text and unknown codes alone", () => {
    expect(toFriendly("Hello [friend] {{other}}")).toBe("Hello [friend] {{other}}");
    expect(toTokens("Dear [first name]")).toBe("Dear {{firstName}}");
  });
});
