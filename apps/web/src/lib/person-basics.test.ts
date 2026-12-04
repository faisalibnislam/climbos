// People basics: the field rules the Edit dialog and Add person share (lib/person-fields), and the person page's
// timeline (lib/person-history): newest first, nothing logged twice, edits worded plainly.
import { describe, expect, it } from "vitest";
import { normaliseLinkedIn } from "@climbos/leads/directory";
import { checkPersonField, fieldSourceLine, personFieldError, roughLinkedIn } from "./person-fields";
import { buildPersonTimeline, listWords, type ActivityRow, type PersonReply, type SentEmail } from "./person-history";

describe("checkPersonField", () => {
  it("tidies values: trimmed, emails lower-cased, blanks as null", () => {
    expect(checkPersonField("full_name", "  Ana Lee ")).toEqual({ ok: true, value: "Ana Lee" });
    expect(checkPersonField("email", " Ana@Smile.CO.uk ")).toEqual({ ok: true, value: "ana@smile.co.uk" });
    expect(checkPersonField("role", "   ")).toEqual({ ok: true, value: null });
    expect(checkPersonField("company_id", "")).toEqual({ ok: true, value: null });
  });

  it("refuses what the database would refuse, in plain words", () => {
    expect(personFieldError("email", "ana@")).toBe("That email doesn't look right.");
    expect(personFieldError("phone", "call me")).toBe("That phone number doesn't look right.");
    expect(personFieldError("role", "x".repeat(121))).toMatch(/under 120/);
    expect(personFieldError("company_id", "not-a-uuid")).toBe("Company not found.");
    expect(personFieldError("linkedin_url", "https://example.com/ana")).toMatch(/linkedin\.com\/in/);
  });

  it("keeps lists without blanks or repeats, and checks each entry", () => {
    expect(checkPersonField("other_emails", ["A@x.com", "a@x.com", " ", "b@y.org"])).toEqual({ ok: true, value: ["a@x.com", "b@y.org"] });
    expect(checkPersonField("other_phones", ["+44 7700 900123", "+44 7700 900123"])).toEqual({ ok: true, value: ["+44 7700 900123"] });
    expect(personFieldError("other_emails", ["nope"])).toBe('"nope" doesn\'t look like an email.');
    expect(personFieldError("other_emails", Array.from({ length: 21 }, (_, i) => `p${i}@x.com`))).toMatch(/20/);
    expect(personFieldError("other_emails", "a@x.com")).toBe("Expected a list.");
  });

  it("stores LinkedIn links in one form, the same in the browser and on the server", () => {
    for (const raw of ["linkedin.com/in/Ana-Lee", "https://uk.linkedin.com/in/ana-lee/", "http://www.linkedin.com/in/ana-lee?trk=x"]) {
      expect(roughLinkedIn(raw)).toBe("https://www.linkedin.com/in/ana-lee");
      expect(checkPersonField("linkedin_url", raw, normaliseLinkedIn)).toEqual({ ok: true, value: "https://www.linkedin.com/in/ana-lee" });
    }
    expect(roughLinkedIn("https://www.linkedin.com/company/acme")).toBeNull();
  });
});

describe("fieldSourceLine", () => {
  it("says a hand edit wins, and where enrichment found the rest", () => {
    expect(fieldSourceLine({ source: "workspace", manual: true })).toBe("Edited by hand");
    // A fix made before this marker existed (the Directory link's trigger wrote source "workspace").
    expect(fieldSourceLine({ source: "workspace" })).toBe("Edited by hand");
    expect(fieldSourceLine({ source: "directory" })).toBe("From the Directory");
    expect(fieldSourceLine({ source: "website", url: "https://x" })).toBe("From their website");
    expect(fieldSourceLine({ source: "something_new" })).toBeNull();
    expect(fieldSourceLine(null)).toBeNull();
  });
});

const act = (id: number, kind: string, at: string, details: Record<string, unknown> = {}, title = kind): ActivityRow => ({ id, kind, title, details, actor_id: "u1", created_at: at, edited_at: null });
const sent = (id: string, at: string, itemId: string | null): SentEmail => ({ id, at, subject: "Hello", status: "sent", kind: "campaign", step: 0, to: "ana@x.com", openedAt: null, clickedAt: null, bounced: false, threadId: "t1", itemId, batchId: "b1" });
const reply = (id: string, at: string, itemId: string | null): PersonReply => ({ id, at, kind: "reply", subject: "Re: Hello", text: "Yes please", from: "ana@x.com", threadId: "t1", itemId, batchId: "b1" });

describe("buildPersonTimeline", () => {
  it("merges every source newest first", () => {
    const t = buildPersonTimeline({
      activities: [act(1, "note", "2026-12-01T10:00:00Z", {}, "Call back Monday")],
      enrichment: [{ id: 7, source: "website", ok: true, fields: ["email"], confidence: 0.9, note: null, error: null, created_at: "2026-11-30T09:00:00Z" }],
      consents: [{ id: "c1", channel: "email", purpose: "marketing", basis: "opted_in", granted: true, source: "Form", recorded_by: null, created_at: "2026-11-29T09:00:00Z" }],
      sent: [sent("m1", "2026-12-02T08:00:00Z", "i1")],
      replies: [reply("m2", "2026-12-03T08:00:00Z", "i1")],
    });
    expect(t.map((e) => e.type)).toEqual(["reply", "sent", "note", "enrichment", "consent"]);
    expect(t[2]).toMatchObject({ type: "note", id: 1, text: "Call back Monday", who: "u1" });
  });

  it("drops a send or reply activity when its message is shown, keeps it otherwise", () => {
    const t = buildPersonTimeline({
      activities: [
        act(1, "outreach.emailed", "2026-12-02T08:00:01Z", { item_id: "i1" }),
        act(2, "outreach.replied", "2026-12-03T08:00:01Z", { item_id: "i1", excerpt: "Yes please" }),
        act(3, "outreach.emailed", "2026-11-01T08:00:00Z", { item_id: "old" }),
      ],
      enrichment: [],
      consents: [],
      sent: [sent("m1", "2026-12-02T08:00:00Z", "i1")],
      replies: [reply("m2", "2026-12-03T08:00:00Z", "i1")],
    });
    expect(t.map((e) => e.key)).toEqual(["rm2", "sm1", "a3"]);
  });

  it("words hand edits by field", () => {
    const t = buildPersonTimeline({ activities: [act(1, "person.edited", "2026-12-01T10:00:00Z", { fields: ["email", "other_phones", "company_id"] }, "Edited by hand")], enrichment: [], consents: [], sent: [], replies: [] });
    expect(t[0]).toMatchObject({ type: "activity", text: "Changed email, other phones and company" });
    expect(listWords(["name"])).toBe("name");
  });
});
