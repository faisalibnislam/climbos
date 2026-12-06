import { describe, expect, it } from "vitest";
import { costOf, describe as describeApproval, sourceOf, type ApprovalRow } from "./approvals";

const row = (kind: string, payload: Record<string, unknown>, extra: Partial<ApprovalRow> = {}): ApprovalRow => ({
  id: "a1",
  kind,
  title: "Turn on journey: Welcome",
  summary: null,
  estimated_cost_cents: 0,
  status: "pending",
  created_at: "2026-11-30T12:00:00Z",
  decided_at: null,
  requested_by: null,
  decided_by: null,
  payload,
  ...extra,
});

describe("approval cards", () => {
  it("says who a journey reaches and previews its emails for a real person, never [First name]", () => {
    const d = describeApproval(row("journey.activate", { journey_id: "j1", steps: 2 }), {
      slug: "acme",
      tz: "UTC",
      journey: {
        name: "Welcome",
        link: null,
        business: "Acme",
        people: 14,
        sample: { full_name: "Ada Lovelace", email: "ada@example.com" },
        steps: [
          { subject: "Welcome, {{firstName}}", body: "Hi [First name], thanks for joining {{business}}.", wait_hours: 0 },
          { subject: "Still there?", body: "Checking in.", wait_hours: 72 },
        ],
      },
    });
    expect(d.headline).toBe("Turn on Welcome: 2 emails to 14 people");
    expect(d.reach).toBe("14 people in this journey");
    expect(d.preview?.type).toBe("email");
    if (d.preview?.type !== "email") return;
    expect(d.preview.sample).toEqual({ name: "Ada Lovelace", detail: "ada@example.com", real: true });
    const body = d.preview.emails[0]!.body;
    expect(body.find((p) => p.kind === "field" && p.name === "firstName")).toMatchObject({ value: "Ada" });
    expect(JSON.stringify(d.preview)).not.toContain("[First name]");
    expect(d.preview.emails[1]!.label).toBe("Email 2, 3 days later");
  });

  it("previews an outreach campaign for its first person, with each version and the mailboxes", () => {
    const d = describeApproval(
      row("outreach.email", {
        batch_id: "b1",
        people: 2,
        mailboxes: ["a@acme.example", "b@acme.example"],
        steps: [{ subject: "Quick question, {{first_name}}", body: "Hi {{first_name}} at {{company}}", variants: [{ key: "B", subject: null, body: "Hello {{first_name}}" }] }],
      }, { title: "Send outreach: Dentists" }),
      { slug: "acme", tz: "UTC", outreach: [{ id: "i1", batch_id: "b1", email: "jo@smile.example", vars: { first_name: "Jo", full_name: "Jo Smile", company: "Smile Co" }, message: null, send_after: null }] },
    );
    expect(d.headline).toBe("Send 1 email to 2 people: Dentists");
    expect(d.note).toContain("2 mailboxes in turn");
    if (d.preview?.type !== "email") throw new Error("expected an email preview");
    expect(d.preview.emails.map((e) => e.label)).toEqual(["First email, version A", "First email, version B"]);
    expect(d.preview.emails[1]!.subject.find((p) => p.kind === "field")).toMatchObject({ value: "Jo" });
  });

  it("says what changed in a running campaign, with the new emails only when they changed (G7)", () => {
    const steps = [{ subject: "Hello {{first_name}}", body: "Hi {{first_name}}" }];
    const copy = describeApproval(
      row("outreach.email", { batch_id: "b1", revision: true, people: 0, changes: ["the emails", "the name (now Dentists 2)"], steps, steps_changed: true }, { title: "Change outreach: Dentists 2" }),
      { slug: "acme", tz: "UTC", outreach: [] },
    );
    expect(copy.headline).toBe("Change Dentists 2: the emails and the name (now Dentists 2)");
    expect(copy.reach).toBe("No new people");
    expect(copy.note).toContain("approved version keeps sending");
    expect(copy.preview?.type).toBe("email");
    const people = describeApproval(row("outreach.email", { batch_id: "b1", revision: true, people: 3, changes: ["3 new people"], steps, steps_changed: false }, { title: "Change outreach: Dentists" }), {
      slug: "acme",
      tz: "UTC",
      outreach: [{ id: "i1", batch_id: "b1", email: "jo@smile.example", vars: { first_name: "Jo" }, message: null, send_after: null, pending_approval: true }],
    });
    expect(people.headline).toBe("Change Dentists: 3 new people");
    expect(people.reach).toBe("3 new people");
    const settingsOnly = describeApproval(row("outreach.email", { batch_id: "b1", revision: true, people: 0, changes: ["the settings"], steps, steps_changed: false }, { title: "Change outreach: D" }), { slug: "acme", tz: "UTC", outreach: [] });
    expect(settingsOnly.preview).toBeNull();
  });

  it("states the spend of an ad launch and links each approval to its source", () => {
    const a = row("ads.launch", { campaign_id: "c1", currency: "GBP", daily_budget_minor: 4000, lifetime_cap_minor: 40000 });
    expect(costOf({ ...a, estimated_cost_cents: 40000 })).toBe("Up to £40.00 a day, £400.00 in total");
    expect(costOf(row("journey.activate", {}))).toBe("No spend");
    expect(sourceOf("acme", row("outreach.email", { batch_id: "b1" }))?.href).toBe("/app/acme/outreach/campaigns/b1");
  });
});
