import { describe, expect, it } from "vitest";
import {
  bridgeTokenProblem,
  bridgeUrlProblem,
  composeEmails,
  itemProgress,
  itemStatusFromBridge,
  missingCounts,
  outcomeLabel,
  renderTemplate,
  replySubject,
  stepsProblem,
  unknownVariables,
  waitLabel,
} from "./outreach";

const footer = { senderName: "Ann at Acme", postalAddress: "1 High Street, Leeds" };

describe("templates", () => {
  it("fills variables, uses fallbacks and reports what is missing", () => {
    expect(renderTemplate("Hi {{ first_name }} at {{company}}", { first_name: "Ann", company: "Smile" })).toEqual({ text: "Hi Ann at Smile", missing: [] });
    expect(renderTemplate("Hi {{first_name|there}}", {})).toEqual({ text: "Hi there", missing: [] });
    expect(renderTemplate("Hi {{first_name}}", { first_name: "  " })).toEqual({ text: "Hi ", missing: ["first_name"] });
    // Values are not templates themselves.
    expect(renderTemplate("{{company}}", { company: "{{first_name}}" }).text).toBe("{{first_name}}");
    expect(unknownVariables("{{first_name}} {{favourite_colour}}")).toEqual(["favourite_colour"]);
  });

  it("checks steps like the database does, plus unknown variables", () => {
    expect(stepsProblem([])).toMatch(/first email/);
    expect(stepsProblem([{ body: "x" }])).toMatch(/subject/);
    expect(stepsProblem([{ subject: "a\nb", body: "x" }])).toMatch(/one line/);
    expect(stepsProblem([{ subject: "Hi", body: "x" }, { body: "y" }])).toMatch(/1 to 30/);
    expect(stepsProblem([{ subject: "Hi {{nickname}}", body: "x" }])).toMatch(/Unknown variable: \{\{nickname\}\}/);
    expect(stepsProblem([{ subject: "Hi", body: "x" }, { body: "y", delay_days: 3 }, { body: "z", delay_days: 5 }])).toBeNull();
    const follow = { body: "w", delay_days: 5 };
    expect(stepsProblem([{ subject: "Hi", body: "x" }, follow, follow, follow, follow])).toBeNull();
    expect(stepsProblem([{ subject: "Hi", body: "x" }, follow, follow, follow, follow, follow])).toMatch(/four follow-ups/);
    // Follow-ups may have their own one-line subject, with the same variables, and calendar days.
    expect(stepsProblem([{ subject: "Hi", body: "x" }, { subject: "New idea for {{company}}", body: "y", delay_days: 2, business_days: false }])).toBeNull();
    expect(stepsProblem([{ subject: "Hi", body: "x" }, { subject: "a\nb", body: "y", delay_days: 2 }])).toMatch(/one line/);
    expect(stepsProblem([{ subject: "Hi", body: "x" }, { subject: "{{nickname}}", body: "y", delay_days: 2 }])).toMatch(/Unknown variable/);
  });

  it("takes task steps after the first email, without needing the person's details (G24)", () => {
    const first = { subject: "Hi", body: "x" };
    const call = { type: "task" as const, task: "call" as const, body: "Ask about {{first_name}}'s week.", delay_days: 2 };
    expect(stepsProblem([first, call])).toBeNull();
    expect(stepsProblem([{ ...call, subject: "Hi" }])).toMatch(/always an email/);
    expect(stepsProblem([first, { ...call, task: "fax" as never }])).toMatch(/Choose what the task is/);
    expect(stepsProblem([first, { ...call, body: " " }])).toMatch(/what to do/);
    expect(stepsProblem([first, { ...call, delay_days: 0 }])).toMatch(/1 to 30/);
    expect(stepsProblem([first, { ...call, type: "sms" as never }])).toMatch(/not valid/);
    // The task's text isn't an email: a missing first name doesn't block the emails.
    expect("missing" in composeEmails([first, call, { body: "Following up", delay_days: 3 }], {}, footer)).toBe(false);
  });

  it("composes every email with the sender and postal address", () => {
    const steps = [{ subject: "For {{company}}", body: "Hi {{first_name|there}}" }, { body: "Following up", delay_days: 3 }];
    expect(composeEmails(steps, { company: "Smile" }, footer)).toEqual({
      subject: "For Smile",
      bodies: ["Hi there\n\n--\nAnn at Acme\n1 High Street, Leeds", "Following up\n\n--\nAnn at Acme\n1 High Street, Leeds"],
      subjects: ["For Smile", "Re: For Smile"],
      threaded: [true, true],
    });
    expect(composeEmails(steps, {}, footer)).toEqual({ missing: ["company"] });
    expect(missingCounts(steps, [{}, { company: "x" }, {}])).toEqual({ company: 2 });
  });

  it("says in the first email where the address was found", () => {
    const steps = [{ subject: "Hi", body: "Hello" }, { body: "Again", delay_days: 3 }];
    const vars = { notice: "I found your work address on https://smile.co.uk/team." } as Record<string, string>;
    const r = composeEmails(steps, vars, footer);
    expect(r).toEqual({
      subject: "Hi",
      bodies: [
        "Hello\n\n--\nAnn at Acme\n1 High Street, Leeds\n\nI found your work address on https://smile.co.uk/team.",
        "Again\n\n--\nAnn at Acme\n1 High Street, Leeds",
      ],
      subjects: ["Hi", "Re: Hi"],
      threaded: [true, true],
    });
  });

  it("gives follow-ups the first subject in its thread unless they have their own", () => {
    const steps = [
      { subject: "Quick question for {{company}}", body: "One" },
      { body: "Two", delay_days: 3 },
      { subject: "re: Quick question for {{company}}", body: "Three", delay_days: 3 },
      { subject: "A new idea for {{company}}", body: "Four", delay_days: 5, business_days: false },
    ];
    const r = composeEmails(steps, { company: "Smile" }, footer);
    expect(r).toMatchObject({
      subjects: ["Quick question for Smile", "Re: Quick question for Smile", "re: Quick question for Smile", "A new idea for Smile"],
      threaded: [true, true, true, false],
    });
    expect(replySubject("Re: Hello")).toBe("Re: Hello");
    expect(waitLabel({ delay_days: 3 })).toBe("3 working days");
    expect(waitLabel({ delay_days: 1, business_days: false })).toBe("1 day");
  });
});

describe("sequence progress", () => {
  it("says where each person is and why they stopped", () => {
    const base = { steps_sent: 0, next_send_at: null, outcome: null };
    expect(itemProgress({ ...base, status: "queued" }, 3).label).toBe("Waiting for the first email");
    expect(itemProgress({ ...base, status: "emailed", steps_sent: 2, next_send_at: "2026-12-07T10:00:00Z" }, 3)).toEqual({
      label: "Step 2 of 3 sent",
      detail: "next: step 3",
      next: "2026-12-07T10:00:00Z",
    });
    expect(itemProgress({ ...base, status: "emailed", steps_sent: 3 }, 3).next).toBeNull();
    expect(itemProgress({ ...base, status: "replied", steps_sent: 2 }, 3).label).toBe("Stopped: replied after step 2");
    expect(itemProgress({ ...base, status: "stopped", steps_sent: 1, outcome: "consent_withdrawn" }, 3)).toMatchObject({ label: "Stopped after step 1", detail: "consent withdrawn" });
    expect(itemProgress({ ...base, status: "finished", steps_sent: 3 }, 3).label).toBe("Finished: no reply to 3 emails");
    expect(outcomeLabel("missing_first_name")).toBe("no first name");
  });
});

describe("bridge", () => {
  it("allows plain http only on Fly's private network or this machine", () => {
    expect(bridgeUrlProblem("http://climbos-oo-acme.internal:8080")).toBeNull();
    expect(bridgeUrlProblem("http://localhost:8080")).toBeNull();
    expect(bridgeUrlProblem("https://oo.example.com")).toBeNull();
    expect(bridgeUrlProblem("http://oo.example.com")).toMatch(/https/);
    expect(bridgeUrlProblem("https://user:pass@oo.example.com")).toMatch(/token out/);
    expect(bridgeUrlProblem("not a url")).toMatch(/full URL/);
    expect(bridgeTokenProblem("short")).toMatch(/32/);
    expect(bridgeTokenProblem("a".repeat(64))).toBeNull();
  });

  it("maps OpenOutSend deal states to item statuses", () => {
    expect(itemStatusFromBridge({ lead_id: "x", state: "Ready to Email" }).status).toBe("pushed");
    expect(itemStatusFromBridge({ lead_id: "x", state: "Emailed", emailed_at: "t" }).status).toBe("emailed");
    expect(itemStatusFromBridge({ lead_id: "x", state: "Emailed", replied_at: "t" }).status).toBe("replied");
    expect(itemStatusFromBridge({ lead_id: "x", state: "Emailed", replied_at: "t", stop_requested: true })).toEqual({ status: "opted_out", outcome: "asked_to_stop" });
    expect(itemStatusFromBridge({ lead_id: "x", state: "Completed", outcome: "unsubscribed" }).status).toBe("opted_out");
    expect(itemStatusFromBridge({ lead_id: "x", state: "Completed", outcome: "undeliverable" }).status).toBe("bounced");
    expect(itemStatusFromBridge({ lead_id: "x", state: "Completed", outcome: "unresponsive" })).toEqual({ status: "finished", outcome: "unresponsive" });
    expect(itemStatusFromBridge({ lead_id: "x", state: "Ready to Email", stop: true }).status).toBe("stopped");
  });
});
