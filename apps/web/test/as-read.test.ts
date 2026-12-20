import { expect, it } from "vitest";
import { asRead } from "../src/screens/automations/settings";

const holes = [{ key: "firstName|there", title: "First name" }, { key: "trigger.number", title: "Invoice number" }];
it("says how a line with fields reads, filled in and empty", () => {
  expect(asRead("Hi {{firstName|there}},\n\nThanks.", holes)).toEqual({ full: "Hi Ann,", empty: "Hi there," });
  expect(asRead("Invoice {{trigger.number}} is due", holes)).toEqual({ full: "Invoice INV-0042 is due", empty: null });
  expect(asRead("No fields here", holes)).toBeNull();
});
