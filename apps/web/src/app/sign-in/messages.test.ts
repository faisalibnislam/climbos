import { describe, expect, it } from "vitest";
import { signInError } from "./messages";

describe("signInError", () => {
  it("maps codes to plain messages", () => {
    expect(signInError("invite-only")?.kind).toBe("invite-only");
    expect(signInError("start")?.message).toMatch(/didn't start/);
    expect(signInError(undefined)).toBeNull();
  });

  it("never shows text taken from the address", () => {
    const e = signInError("Your account is locked, call 0800 000 000");
    expect(e?.message).toBe("We couldn't finish signing you in. Please try again.");
  });
});
