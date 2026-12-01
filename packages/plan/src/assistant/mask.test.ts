import { describe, expect, it } from "vitest";
import { Masker, holdsContactDetails, looksLikePhone, maskOneWay } from "./mask";

describe("Masker", () => {
  it("round-trips emails and phone numbers in free text", () => {
    const m = new Masker();
    const text = "Write to Jane.Roe@acme-dental.co.uk or call +1 (512) 555-0001, or her colleague at bob@acme.com (512.555.0002).";
    const masked = m.maskText(text);
    expect(masked).not.toMatch(/acme-dental|bob@|555/);
    expect(masked).toContain("[[email-1]]");
    expect(masked).toContain("[[email-2]]");
    expect(masked).toContain("[[phone-1]]");
    expect(masked).toContain("[[phone-2]]");
    expect(m.unmaskText(masked)).toBe(text);
  });

  it("gives the same value the same placeholder, whatever its case or spacing", () => {
    const m = new Masker();
    expect(m.maskText("JANE@acme.com")).toBe(m.maskText("jane@ACME.com"));
    expect(m.maskText("+44 20 7946 0958")).toBe(m.maskText("+442079460958"));
    expect(m.size).toBe(2);
  });

  it("masks structured data by key, keeps ids, counts, dates and money readable", () => {
    const m = new Masker();
    const row = {
      id: 1234567890123,
      person_ids: [9876543210, 9876543211],
      company_id: "123e4567-e89b-12d3-a456-426614174000",
      name: "Jane Roe",
      email: "jane@acme.com",
      phone: "+15125550001",
      phone_display: "+1 512 555 0001",
      mobile: 447700900123,
      employees: 12000000,
      revenue: "1 250 000",
      founded: 1999,
      updated: "2026-11-30",
      ip: "192.168.10.200",
      note: "Met on 2026-11-30, budget 25,000,000; call 07700 900123.",
    };
    const masked = m.mask(row);
    expect(masked.id).toBe(1234567890123);
    expect(masked.person_ids).toEqual([9876543210, 9876543211]);
    expect(masked.company_id).toBe(row.company_id);
    expect(masked.name).toBe("Jane Roe");
    expect(masked.email).toBe("[[email-1]]");
    expect(masked.phone).toBe("[[phone-1]]");
    expect(masked.phone_display).toBe("[[phone-1]]");
    expect(masked.mobile).toMatch(/^\[\[phone-\d\]\]$/);
    expect(masked.employees).toBe(12000000);
    expect(masked.revenue).toBe("1 250 000");
    expect(masked.founded).toBe(1999);
    expect(masked.updated).toBe("2026-11-30");
    expect(masked.ip).toBe("192.168.10.200");
    expect(masked.note).toContain("2026-11-30");
    expect(masked.note).toContain("25,000,000");
    expect(masked.note).not.toContain("900123");
    // Back to the real values (a number that was masked comes back as text; one number in two spellings comes back in the first).
    expect(m.unmask(masked)).toEqual({ ...row, mobile: "447700900123", phone_display: "+15125550001" });
    // The input object wasn't changed.
    expect(row.email).toBe("jane@acme.com");
  });

  it("puts values back in a tool's input and leaves invented placeholders alone", () => {
    const m = new Masker();
    m.maskText("jane@acme.com");
    const input = { to: "[[email-1]]", cc: ["[[email-7]]"], body: "Hi [[email-1]]" };
    expect(m.unmask(input)).toEqual({ to: "jane@acme.com", cc: ["[[email-7]]"], body: "Hi jane@acme.com" });
    expect(m.unknownPlaceholders(input)).toEqual(["[[email-7]]"]);
  });

  it("tells phone numbers from other numbers", () => {
    for (const p of ["+1 512 555 0001", "(512) 555-0001", "020 7946 0958", "+447700900123", "0049 30 1234567", "5125550001"]) expect(looksLikePhone(p), p).toBe(true);
    for (const n of ["2026-11-30", "12 345", "1234567", "192.168.1.1", "3.14159", "1 250 000", "12,345,678", "123456"]) expect(looksLikePhone(n), n).toBe(false);
  });

  it("one-way masking catches what slipped through, in JSON text too", () => {
    const out = maskOneWay({ messages: [{ role: "tool", output: '{"name":"Jane","email":"jane@acme.com","phone":"+1 512 555 0001","id":1234567890123}' }] });
    const s = JSON.stringify(out);
    expect(s).not.toContain("jane@acme.com");
    expect(s).not.toContain("555 0001");
    expect(s).toContain("1234567890123");
    expect(holdsContactDetails("nothing here, order 42")).toBe(false);
    expect(holdsContactDetails("mail me: a@b.io")).toBe(true);
  });
});
