import { describe, expect, it } from "vitest";
import {
  bridgeTokenProblem,
  bridgeUrlProblem,
  composeEmails,
  itemStatusFromBridge,
  missingCounts,
  renderTemplate,
  stepsProblem,
  unknownVariables,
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
    expect(stepsProblem([{ subject: "Hi", body: "x" }, { body: "y", delay_days: 3 }, { body: "z", delay_days: 5 }, { body: "w", delay_days: 5 }])).toMatch(/two follow-ups/);
  });

  it("composes every email with the sender and postal address", () => {
    const steps = [{ subject: "For {{company}}", body: "Hi {{first_name|there}}" }, { body: "Following up", delay_days: 3 }];
    expect(composeEmails(steps, { company: "Smile" }, footer)).toEqual({
      subject: "For Smile",
      bodies: ["Hi there\n\n--\nAnn at Acme\n1 High Street, Leeds", "Following up\n\n--\nAnn at Acme\n1 High Street, Leeds"],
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
    });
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
