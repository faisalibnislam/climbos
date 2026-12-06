import { describe, expect, it } from "vitest";
import { readingText, websiteDomain } from "./website-name";

describe("adding a company from its website", () => {
  it("takes the domain from what was pasted", () => {
    expect(websiteDomain("https://www.Acme.com/about?x=1")).toBe("acme.com");
    expect(websiteDomain("acme.co.uk")).toBe("acme.co.uk");
    expect(websiteDomain(" www.acme.io ")).toBe("acme.io");
    expect(websiteDomain("Acme Ltd")).toBeNull();
    expect(websiteDomain("jane@acme.com")).toBeNull();
    expect(websiteDomain("ftp://acme.com")).toBeNull();
    expect(websiteDomain("10.0.0.1")).toBeNull();
    expect(websiteDomain("localhost")).toBeNull();
  });

  it("says where the name came from and when it's only a guess", () => {
    expect(readingText({ outcome: "found", name: "Acme", message: "" })).toBe("From their website: Acme");
    expect(readingText({ outcome: "guess", name: "Acme", message: "" })).toBe("Guessed from the web address: Acme. Check it.");
    expect(readingText({ outcome: "mail_host", name: null, message: "" })).toBe("That's an email provider, not a company.");
    expect(readingText({ outcome: "unreachable", name: null, message: "acme.com's website didn't answer" })).toBe("acme.com's website didn't answer");
  });
});
