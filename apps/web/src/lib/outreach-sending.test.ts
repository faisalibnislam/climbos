import { describe, expect, it } from "vitest";
import { customerSending } from "./outreach-sending";

describe("customerSending", () => {
  it("hides managed sending while it is switched off", () => {
    expect(customerSending({ mode: "managed", managed_available: true }, false)).toEqual({ mode: "unavailable", managed_available: false });
    expect(customerSending({ mode: "own", managed_available: true }, false)).toEqual({ mode: "own", managed_available: false });
  });
  it("leaves it alone when switched on", () => {
    expect(customerSending({ mode: "managed", managed_available: true }, true)).toEqual({ mode: "managed", managed_available: true });
  });
});
