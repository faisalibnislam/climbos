import { describe, expect, it } from "vitest";
import { daysLabel, launchChecklist, missingFields, type LaunchFacts } from "./launch-checklist";

const ready: LaunchFacts = {
  status: "draft",
  steps: [{ subject: "Hi {{first_name}}", body: "Hello {{first_name}}, a quick one about {{company}}." }],
  stepsProblem: null,
  settings: { schedule: { days: [1, 2, 3, 4, 5], start_minute: 540, end_minute: 1020, time_zone: "Europe/London" } },
  people: 2,
  sample: [
    { id: "a", email: "bob@buyer.test", vars: { first_name: "Bob", company: "Buyer" }, message: null },
    { id: "b", email: "kim@shop.test", vars: { first_name: "Kim", company: "Shop" }, message: null },
  ],
  mailboxes: [{ address: "ada@acme.test", status: "active" }],
  domains: [{ domain: "acme.test", checked_at: "2026-12-01T09:00:00Z", checks: [{ key: "spf", status: "pass" }, { key: "dkim", status: "pass" }, { key: "dmarc", status: "pass" }, { key: "mx", status: "warn" }] }],
  sender: { sender_name: "Ada", postal_address: "1 Main St", time_zone: "Europe/London" },
  test: null,
};
const byKey = (f: LaunchFacts) => Object.fromEntries(launchChecklist("acme", "c1", f).map((i) => [i.key, i]));

describe("launchChecklist", () => {
  it("lists every check in order, ending in the test and the approval", () => {
    const items = launchChecklist("acme", "c1", ready);
    expect(items.map((i) => [i.key, i.state])).toEqual([
      ["emails", "done"],
      ["people", "done"],
      ["mailbox", "done"],
      ["domain", "done"],
      ["schedule", "done"],
      ["address", "done"],
      ["preview", "done"],
      ["test", "todo"],
      ["approval", "todo"],
    ]);
    const k = byKey(ready);
    expect(k.schedule!.detail).toBe("Mon–Fri, 9:00–17:00, in each person's own time zone when known, else Europe/London.");
    expect(k.domain!.detail).toBe("SPF, DKIM and DMARC pass for acme.test.");
    expect(k.approval!.detail).toMatch(/Owner or Admin/);
  });

  it("points each gap at the one place that fixes it", () => {
    const k = byKey({ ...ready, stepsProblem: "Write the first email.", people: 0, mailboxes: [], sender: { sender_name: null, postal_address: null, time_zone: null }, settings: {} });
    expect(k.emails).toMatchObject({ state: "todo", detail: "Write the first email.", href: "/app/acme/outreach/campaigns/c1/sequence" });
    expect(k.people).toMatchObject({ state: "todo", href: "/app/acme/outreach/campaigns/c1/people", action: "Add people" });
    expect(k.mailbox).toMatchObject({ state: "todo", href: "/app/acme/outreach/mailboxes", action: "Connect a mailbox" });
    expect(k.address).toMatchObject({ state: "todo", href: "/app/acme/settings/business" });
    expect(k.schedule).toMatchObject({ state: "warn", action: "Set a time zone" });
    // No domain line without a mailbox, and no preview without people and emails.
    expect(k.domain).toBeUndefined();
    expect(k.preview).toBeUndefined();
  });

  it("flags failing or unchecked domain records, and skips free-mail domains", () => {
    const failing = { ...ready, domains: [{ ...ready.domains[0]!, checks: [{ key: "spf", status: "pass" as const }, { key: "dmarc", status: "fail" as const }] }] };
    expect(byKey(failing).domain).toMatchObject({ state: "todo", href: "/app/acme/outreach/deliverability" });
    expect(byKey({ ...ready, domains: [] }).domain).toMatchObject({ state: "warn", detail: "acme.test hasn't been checked yet." });
    expect(byKey({ ...ready, mailboxes: [{ address: "ada@gmail.com", status: "active" }], domains: [] }).domain).toMatchObject({ state: "done" });
  });

  it("warns about paused mailboxes and people missing a merge field", () => {
    const k = byKey({ ...ready, mailboxes: [...ready.mailboxes, { address: "bo@acme.test", status: "paused" }], sample: [...ready.sample, { id: "c", email: "x@y.test", vars: { company: "Y" }, message: null }] });
    expect(k.mailbox).toMatchObject({ state: "warn", detail: "Sends from ada@acme.test. 1 mailbox is paused." });
    expect(k.preview).toMatchObject({ state: "warn", detail: "1 person has no first_name, which the emails use. They'd be skipped." });
  });

  it("shows how the last test went and where the approval stands", () => {
    expect(byKey({ ...ready, test: { status: "done", error: null, result: { message: "Sent to ada@acme.test from ada@acme.test, written for bob@buyer.test." } } }).test).toMatchObject({ state: "done", detail: "Sent to ada@acme.test from ada@acme.test, written for bob@buyer.test." });
    expect(byKey({ ...ready, test: { status: "failed", error: "Sign in to ada@acme.test again first.", result: null } }).test).toMatchObject({ state: "warn", detail: "The last test wasn't sent: Sign in to ada@acme.test again first." });
    expect(byKey({ ...ready, status: "pending" }).approval!.state).toBe("warn");
    expect(byKey({ ...ready, status: "approved" }).approval!.state).toBe("done");
  });
});

describe("helpers", () => {
  it("names the sending days", () => {
    expect(daysLabel([1, 2, 3, 4, 5])).toBe("Mon–Fri");
    expect(daysLabel([1, 3, 5])).toBe("Mon, Wed, Fri");
    expect(daysLabel([1, 2, 3, 4, 5, 6, 7])).toBe("Every day");
  });
  it("counts people with a missing merge field once, across steps", () => {
    const steps = [{ subject: "Hi {{first_name}}", body: "x" }, { body: "About {{company}}", delay_days: 2 }];
    expect(missingFields({ steps, sender: ready.sender, sample: [{ id: "a", email: "a@b.test", vars: {}, message: null }] })).toEqual({ people: 1, fields: ["first_name", "company"] });
  });
});
