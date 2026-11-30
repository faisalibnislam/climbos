import { describe, expect, it } from "vitest";
import { enrichCompanyPeople } from "./people";
import type { ReacherVerdict } from "./reacher";
import type { WebsiteFacts } from "./types";
import { findPersonEmail } from "./waterfall";

const resolveMx = async () => [{ exchange: "greengen-com.mail.protection.outlook.com", priority: 0 }];

/** A mail server like GreenGen's Microsoft 365: clear answers, only the listed mailboxes exist. */
function server(exists: string[], opts: { catchAll?: boolean; unknown?: boolean } = {}) {
  const asked: string[] = [];
  const reacher = async (email: string): Promise<ReacherVerdict> => {
    asked.push(email);
    const ok = opts.catchAll || exists.includes(email);
    const status = opts.unknown ? "unknown" : ok ? "risky" : "invalid";
    return { email, reachable: status === "unknown" ? "unknown" : ok ? "risky" : "invalid", status, catchAll: opts.catchAll ?? false, disposable: false, role: false, deliverable: null, mxAcceptsMail: true };
  };
  return { reacher, asked };
}

const bradford = { name: { first: "Bradford", last: "Dockser" }, fullName: "Bradford Dockser", websiteEmail: null, linkedin: null, companyName: "GreenGen", domain: "greengen.com" };

describe("more address patterns when the mail server answers clearly", () => {
  it("tries the rarer patterns after the common ones are refused, and stops at the first accepted", async () => {
    const s = server(["bd@greengen.com"]);
    const r = await findPersonEmail(bradford, { pattern: null, resolveMx, reacher: s.reacher, maxExtraGuesses: 9 });
    expect(r.email).toMatchObject({ address: "bd@greengen.com", status: "risky", source: "reacher", pattern: "fl" });
    expect(s.asked.slice(0, 3)).toEqual(["bradford.dockser@greengen.com", "bradford@greengen.com", "bdockser@greengen.com"]);
    expect(s.asked).toHaveLength(3 + r.extraTried);
    expect(r.extraTried).toBeLessThanOrEqual(9);
  });

  it("doesn't try more on a catch-all server, on unclear answers, or when switched off", async () => {
    const all = server([], { catchAll: true });
    expect((await findPersonEmail(bradford, { pattern: null, resolveMx, reacher: all.reacher, maxExtraGuesses: 9 })).extraTried).toBe(0);
    const unclear = server([], { unknown: true });
    expect((await findPersonEmail(bradford, { pattern: null, resolveMx, reacher: unclear.reacher, maxExtraGuesses: 9 })).extraTried).toBe(0);
    const off = server(["bd@greengen.com"]);
    const r = await findPersonEmail(bradford, { pattern: null, resolveMx, reacher: off.reacher });
    expect(r.extraTried).toBe(0);
    expect(r.email).toBeNull();
  });

  it("tries an accepted pattern first for the rest of the company, within a cap", async () => {
    const people = ["Bradford Dockser", "Debra Dockser", "Mandy Lam", "Mark Krog"].map((name) => ({ name, role: "Director", foundOn: "https://greengen.com/leadership/", email: null, linkedin: null }));
    const facts: WebsiteFacts = { url: "https://greengen.com/", title: "GreenGen", description: null, emails: [], phones: [], socials: [], people, tech: [], contactPage: null, address: null };
    const s = server(["bd@greengen.com", "dd@greengen.com", "ml@greengen.com"]);
    const r = await enrichCompanyPeople({ name: "GreenGen", website: "https://greengen.com" }, { crawl: async () => facts, resolveMx, reacher: s.reacher });
    const emails = Object.fromEntries(r.people.map((p) => [p.name, p.email?.address ?? null]));
    expect(emails).toMatchObject({ "Bradford Dockser": "bd@greengen.com", "Debra Dockser": "dd@greengen.com", "Mandy Lam": "ml@greengen.com" });
    // After Bradford, the initials pattern is asked first, so Debra and Mandy take one check each.
    expect(s.asked).toContain("dd@greengen.com");
    const debras = s.asked.filter((a) => /^(debra|dd@|ddockser|d\.dockser|dockser\.debra|dockserd)/.test(a));
    expect(debras).toEqual(["dd@greengen.com"]);
    // Mark has no mailbox: everything refused, and the company's extra checks stay within 24.
    expect(emails["Mark Krog"]).toBeNull();
    const extraForMark = s.asked.filter((a) => /^(m|krog)/.test(a) && a !== "ml@greengen.com" && !a.startsWith("mandy") && !a.startsWith("mlam")).length;
    expect(extraForMark).toBeLessThanOrEqual(3 + 9);
    const capped = server([]);
    await enrichCompanyPeople({ name: "GreenGen", website: "https://greengen.com" }, { crawl: async () => facts, resolveMx, reacher: capped.reacher, maxExtraGuesses: 5 });
    expect(capped.asked.length).toBe(4 * 3 + 5);
  });
});
