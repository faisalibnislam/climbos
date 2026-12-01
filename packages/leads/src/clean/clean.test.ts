import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  caseName,
  cleanCity,
  cleanCompanyName,
  cleanPersonName,
  cleanPhone,
  cleanState,
  cleanTitle,
  cleanupSummary,
  companyKey,
  countryFromPostcode,
  departmentOfTitle,
  emailClass,
  emailNameMatch,
  fixMojibake,
  formatPostcode,
  FREE_MAIL_DOMAINS,
  INDUSTRIES,
  isPersonalEmail,
  isPlaceholderName,
  isTestEmail,
  isThrowawayDomain,
  matchKey,
  nameNeedsWork,
  parseEmployees,
  parseRevenue,
  phoneCountry,
  phonePrefixInfo,
  pickEmail,
  seniorityOfTitle,
  socialLink,
  standardIndustry,
  stateCode,
  tidyField,
  websiteKind,
  nameVariants,
  sameFirstName,
  WEBSITE_KINDS,
  THROWAWAY_DOMAINS,
  TEST_DOMAINS,
} from "./index";

describe("text", () => {
  it("treats placeholder values as empty", () => {
    for (const v of ["N/A", "n/a", "NA", "na", "-", "--", "none", "NULL", "nil", "Unknown", "test", "asdf", "xxx", ".", "#N/A", " — ", "TBD", "not available"]) {
      expect(tidyField(v), v).toBeNull();
    }
    expect(tidyField("Nashville")).toBe("Nashville");
    expect(tidyField("  Acme ​")).toBe("Acme");
    expect(tidyField("﻿Jane\u0007")).toBe("Jane");
    // Names and countries keep "NA" (a surname, Namibia) and placeholders (they mark test data instead).
    expect(tidyField("Na", true)).toBe("Na");
    expect(tidyField("NA", true)).toBe("NA");
    expect(tidyField("asdf", true)).toBe("asdf");
    expect(tidyField("N/A", true)).toBeNull();
  });

  it("repairs text garbled by the wrong encoding", () => {
    expect(fixMojibake("JosÃ© GarcÃ­a")).toBe("José García");
    expect(fixMojibake("MÃ¼ller")).toBe("Müller");
    expect(fixMojibake("Itâ€™s")).toBe("It’s");
    expect(fixMojibake("FranÃ§ois")).toBe("François");
    expect(fixMojibake("SÃ£o Paulo")).toBe("São Paulo");
    expect(fixMojibake("Ã\u0081lvaro")).toBe("Álvaro");
    expect(fixMojibake("JosÃƒÂ©")).toBe("José"); // garbled twice
    expect(fixMojibake("José")).toBe("José");
    expect(fixMojibake("Ãœber Ã")).toBe("Über Ã"); // each garbled run on its own; a lone "Ã" stays
    expect(fixMojibake("plain text")).toBe("plain text");
  });

  it("builds an accent-insensitive key", () => {
    expect(matchKey("José")).toBe(matchKey("Jose"));
    expect(matchKey("Müller")).toBe("muller");
    expect(matchKey("Mueller")).toBe("muller");
    expect(matchKey("MULLER")).toBe("muller");
    expect(matchKey("Schröder")).toBe(matchKey("Schroeder"));
    expect(matchKey("Straße")).toBe("strasse");
    expect(matchKey("Ærø-Bjørn")).toBe("aero bjorn");
    expect(matchKey("O'Brien")).toBe("o brien");
    expect(matchKey("李 伟")).toBe("李 伟");
    expect(matchKey("  ")).toBeNull();
  });
});

describe("names", () => {
  it("fixes all-caps and all-lower names and leaves mixed case alone", () => {
    expect(caseName("JOHN SMITH", "full")).toBe("John Smith");
    expect(caseName("john smith", "full")).toBe("John Smith");
    expect(caseName("MCDONALD", "last")).toBe("McDonald");
    expect(caseName("MACARTHUR", "last")).toBe("MacArthur");
    expect(caseName("MACK", "last")).toBe("Mack");
    expect(caseName("MACHADO", "last")).toBe("Machado");
    expect(caseName("O'BRIEN", "last")).toBe("O'Brien");
    expect(caseName("d'angelo", "last")).toBe("D'Angelo");
    expect(caseName("VAN DER BERG", "last")).toBe("van der Berg");
    expect(caseName("DE LA CRUZ", "last")).toBe("de la Cruz");
    expect(caseName("MARIA DE LA CRUZ", "full")).toBe("Maria de la Cruz");
    expect(caseName("SMITH-JONES", "last")).toBe("Smith-Jones");
    expect(caseName("JEAN-PIERRE", "first")).toBe("Jean-Pierre");
    expect(caseName("DE", "last")).toBe("De");
    expect(caseName("ÉMILE ZOLA", "full")).toBe("Émile Zola");
    // Already mixed case: left as written.
    expect(caseName("DeShawn", "first")).toBe("DeShawn");
    expect(caseName("McKenzie", "last")).toBe("McKenzie");
    expect(caseName("van Gogh", "last")).toBe("van Gogh");
    expect(caseName("eBay Smith", "full")).toBe("eBay Smith");
  });

  it("moves honorifics and suffixes out of names", () => {
    expect(cleanPersonName("DR. SARAH O'NEILL, BDS", "full")).toEqual({ value: "Sarah O'Neill", honorific: "Dr", suffix: "BDS", fixes: ["parts", "case"] });
    expect(cleanPersonName("Mr. Bob J. Smith Jr.", "full")).toMatchObject({ value: "Bob J. Smith", honorific: "Mr", suffix: "Jr." });
    expect(cleanPersonName("Prof. Dr. Hans Müller", "full")).toMatchObject({ value: "Hans Müller", honorific: "Prof Dr" });
    expect(cleanPersonName("Jane Doe PhD", "full")).toMatchObject({ value: "Jane Doe", suffix: "PhD" });
    expect(cleanPersonName("John Smith, CPA, MBA", "full")).toMatchObject({ value: "John Smith", suffix: "CPA, MBA" });
    expect(cleanPersonName("Martin Luther King III", "full")).toMatchObject({ value: "Martin Luther King", suffix: "III" });
    expect(cleanPersonName("Smith, John", "full")).toMatchObject({ value: "John Smith", honorific: null });
    expect(cleanPersonName("Tom (Tommy) Lee", "full")).toMatchObject({ value: "Tom Lee" });
    expect(cleanPersonName('Robert "Bob" Smith', "full")).toMatchObject({ value: "Robert Smith" });
    expect(cleanPersonName("Ms Jane", "first")).toMatchObject({ value: "Jane", honorific: "Ms" });
    expect(cleanPersonName("Major", "first")).toMatchObject({ value: "Major", honorific: null });
    expect(cleanPersonName("Major Tom Smith", "full")).toMatchObject({ value: "Tom Smith", honorific: "Maj" });
    expect(cleanPersonName("Ma", "last")).toMatchObject({ value: "Ma", suffix: null });
    expect(cleanPersonName("Do", "last")).toMatchObject({ value: "Do", suffix: null });
    expect(cleanPersonName("Mr", "full")).toMatchObject({ value: "Mr", honorific: null });
  });

  it("drops emoji and repairs garbled names", () => {
    expect(cleanPersonName("Jane 🚀 Doe", "full")).toMatchObject({ value: "Jane Doe", fixes: ["text"] });
    expect(cleanPersonName("JosÃ© GarcÃ­a", "full")).toMatchObject({ value: "José García", fixes: ["text"] });
    expect(cleanPersonName("🙂", "first")).toMatchObject({ value: null });
  });

  it("only asks about names that may change", () => {
    for (const v of ["John Smith", "Mary-Jane O'Neil", "J. R. Tolkien", "Ana María López", "DeShawn", "Ma Long"]) {
      if (!nameNeedsWork(v)) expect(cleanPersonName(v, "full").value, v).toBe(v);
    }
    expect(nameNeedsWork("John Smith")).toBe(false);
    expect(nameNeedsWork("JOHN SMITH")).toBe(true);
    expect(nameNeedsWork("Dr Jane Smith")).toBe(true);
    expect(nameNeedsWork("Jane Smith, CPA")).toBe(true);
    expect(nameNeedsWork("JosÃ© Garcia")).toBe(true);
  });

  it("knows placeholder names", () => {
    for (const v of ["test", "Test Test", "asdf", "asdf jkl", "Qwerty", "First Last", "FirstName LastName", "xxx", "Mickey Mouse"]) expect(isPlaceholderName(v), v).toBe(true);
    for (const v of ["John Doe", "Jane Smith", "Testa Rossi", "Asdfgh-not", "Na"]) expect(isPlaceholderName(v), v).toBe(v === "Asdfgh-not");
  });
});

describe("titles", () => {
  it("writes out abbreviations", () => {
    expect(cleanTitle("Sr. Mktg Mgr").title).toBe("Senior Marketing Manager");
    expect(cleanTitle("VP Sales").title).toBe("Vice President Sales");
    expect(cleanTitle("SVP, Ops").title).toBe("Senior Vice President, Operations");
    expect(cleanTitle("EVP & CFO").title).toBe("Executive Vice President & Chief Financial Officer");
    expect(cleanTitle("CEO / Founder").title).toBe("Chief Executive Officer / Founder");
    expect(cleanTitle("Software Eng").title).toBe("Software Engineer");
    expect(cleanTitle("VP Eng").title).toBe("Vice President Engineering");
    expect(cleanTitle("Head of Eng").title).toBe("Head of Engineering");
    expect(cleanTitle("Acct Exec").title).toBe("Account Executive");
    expect(cleanTitle("Staff Acct").title).toBe("Staff Accountant");
    expect(cleanTitle("Admin Asst").title).toBe("Administrative Assistant");
    expect(cleanTitle("System Admin").title).toBe("System Administrator");
    expect(cleanTitle("Business Dev Mgr").title).toBe("Business Development Manager");
    expect(cleanTitle("Sr Dev").title).toBe("Senior Developer");
    expect(cleanTitle("Dir. of Mktg").title).toBe("Director of Marketing");
    expect(cleanTitle("V.P. Sales").title).toBe("Vice President Sales");
    expect(cleanTitle("Regional Sales Rep").title).toBe("Regional Sales Representative");
    expect(cleanTitle("Gen Mgr").title).toBe("Gen Manager");
    expect(cleanTitle("Product Manager").title).toBe("Product Manager");
    expect(cleanTitle("Product Manager").fixes).toEqual([]);
  });

  it("cases titles written in one case, keeping acronyms", () => {
    expect(cleanTitle("DIRECTOR OF IT").title).toBe("Director of IT");
    expect(cleanTitle("head of hr and seo").title).toBe("Head of HR and SEO");
    expect(cleanTitle("SR. MKTG MGR")).toMatchObject({ title: "Senior Marketing Manager", seniority: "manager", department: "marketing" });
  });

  it("derives seniority", () => {
    const s = (t: string) => seniorityOfTitle(cleanTitle(t).title);
    expect(s("Founder & CEO")).toBe("founder");
    expect(s("Co-Founder")).toBe("founder");
    expect(s("Owner")).toBe("owner");
    expect(s("Managing Partner")).toBe("partner");
    expect(s("Partner")).toBe("partner");
    expect(s("Product Owner")).toBe("staff");
    expect(s("Channel Partner Manager")).toBe("manager");
    expect(s("HR Business Partner")).toBe("staff");
    expect(s("CFO")).toBe("c_suite");
    expect(s("President")).toBe("c_suite");
    expect(s("Chief Revenue Officer")).toBe("c_suite");
    expect(s("Managing Director")).toBe("c_suite");
    expect(s("VP Sales")).toBe("vp");
    expect(s("SVP Marketing")).toBe("vp");
    expect(s("Vice President of Engineering")).toBe("vp");
    expect(s("Head of Growth")).toBe("head");
    expect(s("Director of Operations")).toBe("director");
    expect(s("General Manager")).toBe("director");
    expect(s("Operations Manager")).toBe("manager");
    expect(s("Team Lead")).toBe("manager");
    expect(s("Supervisor")).toBe("manager");
    expect(s("Senior Software Engineer")).toBe("senior");
    expect(s("Principal Engineer")).toBe("senior");
    expect(s("Lead Engineer")).toBe("senior");
    expect(s("Solutions Architect")).toBe("senior");
    expect(s("Software Engineer")).toBe("staff");
    expect(s("Account Executive")).toBe("staff");
    expect(s("Lead Generation Specialist")).toBe("staff");
    expect(s("Marketing Intern")).toBe("intern");
    expect(s("Junior Developer")).toBe("entry");
    expect(s("Graduate Trainee")).toBe("intern");
    expect(s("Executive Assistant to the CEO")).toBe("entry");
    expect(seniorityOfTitle("")).toBeNull();
  });

  it("keeps accented letters inside a word: \"Président\" isn't PR (public relations)", () => {
    expect(departmentOfTitle("Président directeur général")).not.toBe("marketing");
    expect(departmentOfTitle("Présidente")).toBe("other");
    expect(departmentOfTitle("Prélèvements")).toBe("other");
    // PR, Ops and IT as words still count, next to accented words and digits.
    expect(departmentOfTitle("Responsable PR é")).toBe("marketing");
    expect(departmentOfTitle("PR Manager")).toBe("marketing");
    expect(departmentOfTitle("Ops2 Lead")).toBe("operations");
    expect(departmentOfTitle("IT-Leiter")).toBe("information_technology");
  });

  it("derives the department", () => {
    const d = (t: string) => departmentOfTitle(cleanTitle(t).title);
    expect(d("VP Sales")).toBe("sales");
    expect(d("Account Executive")).toBe("sales");
    expect(d("SDR")).toBe("sales");
    expect(d("Business Development Manager")).toBe("sales");
    expect(d("Head of Marketing")).toBe("marketing");
    expect(d("Product Marketing Manager")).toBe("marketing");
    expect(d("SEO Specialist")).toBe("marketing");
    expect(d("Software Engineer")).toBe("engineering");
    expect(d("CTO")).toBe("engineering");
    expect(d("Data Scientist")).toBe("engineering");
    expect(d("Product Manager")).toBe("product");
    expect(d("UX Designer")).toBe("design");
    expect(d("Product Designer")).toBe("design");
    expect(d("COO")).toBe("operations");
    expect(d("President")).toBe("executive");
    expect(d("Managing Director")).toBe("executive");
    expect(d("General Manager")).toBe("executive");
    expect(d("Chief of Staff")).toBe("executive");
    expect(d("Owner")).toBe("executive");
    expect(d("Partner")).toBe("executive");
    expect(d("Co-Founder & CTO")).toBe("executive");
    expect(d("Vice President of Sales")).toBe("sales");
    expect(d("Product Owner")).toBe("product");
    expect(d("Channel Partner Manager")).toBe("sales");
    expect(d("Physician, MD")).toBe("medical");
    expect(d("Barista")).toBe("other");
    expect(d("Office Manager")).toBe("operations");
    expect(d("Supply Chain Analyst")).toBe("operations");
    expect(d("CFO")).toBe("finance");
    expect(d("Staff Accountant")).toBe("finance");
    expect(d("Controller")).toBe("finance");
    expect(d("HR Manager")).toBe("human_resources");
    expect(d("Talent Acquisition Partner")).toBe("human_resources");
    expect(d("General Counsel")).toBe("legal");
    expect(d("Paralegal")).toBe("legal");
    expect(d("IT Manager")).toBe("information_technology");
    expect(d("System Admin")).toBe("information_technology");
    expect(d("CISO")).toBe("information_technology");
    expect(d("Customer Success Manager")).toBe("customer_success");
    expect(d("Technical Support Engineer")).toBe("customer_success");
    expect(d("Teacher")).toBe("education");
    expect(d("Professor of Biology")).toBe("education");
    expect(d("Registered Nurse")).toBe("medical");
    expect(d("Dentist")).toBe("medical");
    expect(d("CEO")).toBe("executive");
    expect(d("Founder")).toBe("executive");
  });
});

describe("emails", () => {
  it("fixes typing slips on big providers and impossible endings only", () => {
    const e = (r: string) => pickEmail(r).email;
    expect(e("john@gmial.com")).toBe("john@gmail.com");
    expect(e("john@gmai.com")).toBe("john@gmail.com");
    expect(e("john@gamil.com")).toBe("john@gmail.com");
    expect(e("john@gmail.co")).toBe("john@gmail.com");
    expect(e("john@gmail.con")).toBe("john@gmail.com");
    expect(e("john@gmial.con")).toBe("john@gmail.com");
    expect(e("jane@hotmial.com")).toBe("jane@hotmail.com");
    expect(e("jane@hotmal.com")).toBe("jane@hotmail.com");
    expect(e("jane@yaho.com")).toBe("jane@yahoo.com");
    expect(e("jane@outlok.com")).toBe("jane@outlook.com");
    expect(e("ann@acme.con")).toBe("ann@acme.com");
    expect(e("ann@acme.cmo")).toBe("ann@acme.com");
    expect(e("ann@acme.comm")).toBe("ann@acme.com");
    expect(e("ann@acme.co.ukk")).toBe("ann@acme.co.uk");
    expect(e("ann@acme..com")).toBe("ann@acme.com");
    expect(e("ann@acme.com.")).toBe("ann@acme.com");
    expect(e("ann.@acme.com")).toBe("ann@acme.com");
    expect(e("John.Smith @ Gmail . com")).toBe("john.smith@gmail.com");
    expect(e("mailto:<Ann@Acme.com>")).toBe("ann@acme.com");
    // Real domains, including company domains that look like typos, are never changed.
    expect(e("ann@acme.co")).toBe("ann@acme.co");
    expect(e("ann@gmal.co.uk")).toBe("ann@gmal.co.uk");
    expect(e("ann@hotmail.co.uk")).toBe("ann@hotmail.co.uk");
    expect(e("ann@yahoo.ca")).toBe("ann@yahoo.ca");
    expect(e("ann@verizon.com")).toBe("ann@verizon.com");
    expect(e("ann@acmegmial.com")).toBe("ann@acmegmial.com");
    expect(pickEmail("john@gmial.com").fixed).toBe(true);
    expect(pickEmail("John@Gmail.com").fixed).toBe(false);
    expect(pickEmail("no address").email).toBeNull();
  });

  it("classes addresses", () => {
    expect(emailClass("info@acme.com")).toBe("role");
    expect(emailClass("sales+leads@acme.com")).toBe("role");
    expect(emailClass("no-reply@acme.com")).toBe("role");
    expect(emailClass("jane@acme.com", { companyDomain: "acme.com" })).toBe("work");
    expect(emailClass("jane@gmail.com", { companyDomain: "acme.com", companyName: "Acme" })).toBe("personal");
    expect(emailClass("joesplumbing@gmail.com", { companyName: "Joe's Plumbing" })).toBe("sole_trader");
    expect(emailClass("joe@gmail.com")).toBe("personal");
    // A free-mail address that spells only the person's name is theirs, not the business's.
    expect(emailClass("john.smith@gmail.com", { companyName: "Acme Holdings", firstName: "John", lastName: "Smith" })).toBe("personal");
    expect(emailClass("joe@gmail.com", { companyName: "Joes Cafe", firstName: "Joe", lastName: "Bloggs" })).toBe("sole_trader");
    expect(emailClass("bloggsplumbing@gmail.com", { companyName: "Bloggs Plumbing", firstName: "Joe", lastName: "Bloggs" })).toBe("sole_trader");
    expect(emailClass("jane@acme.com")).toBe("work");
    expect(emailClass(null)).toBeNull();
    expect(isPersonalEmail("x@Yahoo.co.uk")).toBe(true);
    expect(isPersonalEmail("x@acme.com")).toBe(false);
  });

  it("uses exactly public.is_free_mail()'s list", () => {
    const sql = readFileSync(join(__dirname, "../../../../supabase/migrations/20261129320000_security_hardening.sql"), "utf8");
    const def = sql.slice(sql.indexOf("create or replace function public.is_free_mail"));
    const body = def.slice(def.indexOf(" in ("), def.indexOf("$$;"));
    const listed = [...body.matchAll(/'([a-z0-9.-]+\.[a-z]{2,})'/g)].map((m) => m[1]!);
    expect(new Set(listed)).toEqual(FREE_MAIL_DOMAINS);
  });

  it("refuses throwaway and test addresses", () => {
    expect(isThrowawayDomain("mailinator.com")).toBe(true);
    expect(isThrowawayDomain("x.mailinator.com")).toBe(true);
    expect(isThrowawayDomain("yopmail.com")).toBe(true);
    expect(isThrowawayDomain("guerrillamail.com")).toBe(true);
    expect(isThrowawayDomain("10minutemail.com")).toBe(true);
    expect(isThrowawayDomain("gmail.com")).toBe(false);
    for (const t of ["test@test.com", "a@example.com", "a@example.org", "jane@acme.test", "x@foo.invalid", "a@localhost.localdomain", "noemail@gmail.com", "none@acme.com", "asdf@asdf.com", "aaa@aaa.com", "qwerty@gmail.com", "email@domain.com", "test@acme.com"]) {
      expect(isTestEmail(t), t).toBe(true);
    }
    for (const t of ["jane@acme.com", "info@acme.com", "testa@rossi.it", "anna@aaa.com.au_"]) expect(isTestEmail(t), t).toBe(false);
  });

  it("scores how the address matches the name", () => {
    expect(emailNameMatch("jane.doe@acme.com", "Jane", "Doe")).toBe("high");
    expect(emailNameMatch("janedoe@acme.com", "Jane", "Doe")).toBe("high");
    expect(emailNameMatch("jdoe@acme.com", "Jane", "Doe")).toBe("high");
    expect(emailNameMatch("j.doe@acme.com", "Jane", "Doe")).toBe("high");
    expect(emailNameMatch("doe.jane@acme.com", "Jane", "Doe")).toBe("high");
    expect(emailNameMatch("janed@acme.com", "Jane", "Doe")).toBe("high");
    expect(emailNameMatch("jane@acme.com", "Jane", "Doe")).toBe("medium");
    expect(emailNameMatch("doe@acme.com", "Jane", "Doe")).toBe("medium");
    expect(emailNameMatch("jane.doe2024@acme.com", "Jane", "Doe")).toBe("high");
    expect(emailNameMatch("janedoe.design@acme.com", "Jane", "Doe")).toBe("low");
    expect(emailNameMatch("jose.garcia@acme.com", "José", "García")).toBe("high");
    expect(emailNameMatch("mark.wilson@acme.com", "Jane", "Doe")).toBe("other");
    expect(emailNameMatch("m.wilson@acme.com", "Jane", "Doe")).toBe("other");
    expect(emailNameMatch("j.wilson@acme.com", "Jane", "Doe")).toBe("none");
    expect(emailNameMatch("ceo@acme.com", "Jane", "Doe")).toBe("none");
    expect(emailNameMatch("info@acme.com", "Jane", "Doe")).toBeNull();
    expect(emailNameMatch("x@acme.com", null, null)).toBeNull();
  });
});

describe("companies", () => {
  it("fixes casing and keeps acronyms", () => {
    expect(cleanCompanyName("ACME HOLDINGS INC").name).toBe("Acme Holdings Inc");
    expect(cleanCompanyName("acme holdings, inc.").name).toBe("Acme Holdings, Inc.");
    expect(cleanCompanyName("IBM").name).toBe("IBM");
    expect(cleanCompanyName("AT&T").name).toBe("AT&T");
    expect(cleanCompanyName("KPMG LLP").name).toBe("KPMG LLP");
    expect(cleanCompanyName("3M COMPANY").name).toBe("3M Company");
    expect(cleanCompanyName("BANK OF AMERICA").name).toBe("Bank of America");
    expect(cleanCompanyName("SIEMENS GMBH").name).toBe("Siemens GmbH");
    expect(cleanCompanyName("eBay Inc.").name).toBe("eBay Inc.");
    expect(cleanCompanyName("McKinsey & Company").name).toBe("McKinsey & Company");
  });

  it("builds a matching key without legal endings, punctuation, accents or The", () => {
    const same = ["The Acme Company, Inc.", "ACME CO", "Acme & Co.", "Acme, LLC", "acme ltd", "Acme Limited", "Acme Corp.", "Acme GmbH", "Acme Pty Ltd", "ACME PLC"];
    for (const n of same) expect(companyKey(n), n).toBe("acme");
    expect(companyKey("Société Générale S.A.")).toBe("societe generale");
    expect(companyKey("Ben & Jerry's")).toBe("ben and jerrys");
    expect(companyKey("A.B.C. Supply Co.")).toBe("abc supply");
    expect(companyKey("Company")).toBe("company");
    expect(companyKey("")).toBeNull();
  });
});

describe("links", () => {
  it("normalises social links to one URL and handle", () => {
    expect(socialLink("x", "https://twitter.com/JaneDoe?ref=x")).toEqual({ url: "https://x.com/janedoe", handle: "janedoe" });
    expect(socialLink("x", "x.com/janedoe/")).toEqual({ url: "https://x.com/janedoe", handle: "janedoe" });
    expect(socialLink("x", "@JaneDoe")).toEqual({ url: "https://x.com/janedoe", handle: "janedoe" });
    expect(socialLink("x", "mobile.twitter.com/jane_doe/status/1")).toEqual({ url: "https://x.com/jane_doe", handle: "jane_doe" });
    expect(socialLink("x", "https://twitter.com/share")).toBeNull();
    expect(socialLink("x", "acme.com")).toBeNull();
    expect(socialLink("facebook", "https://m.facebook.com/AcmePlumbing/")).toEqual({ url: "https://www.facebook.com/acmeplumbing", handle: "acmeplumbing" });
    expect(socialLink("facebook", "facebook.com/profile.php?id=100012345678&ref=bm")).toEqual({ url: "https://www.facebook.com/profile.php?id=100012345678", handle: "100012345678" });
    expect(socialLink("facebook", "https://www.facebook.com/pages/Acme-Plumbing/123456789")).toEqual({ url: "https://www.facebook.com/123456789", handle: "123456789" });
    expect(socialLink("facebook", "https://de-de.facebook.com/acme.plumbing")).toEqual({ url: "https://www.facebook.com/acme.plumbing", handle: "acme.plumbing" });
    expect(socialLink("facebook", "acmeplumbing")).toEqual({ url: "https://www.facebook.com/acmeplumbing", handle: "acmeplumbing" });
    expect(socialLink("facebook", "https://facebook.com/sharer.php?u=x")).toBeNull();
    expect(socialLink("instagram", "https://www.instagram.com/jane.doe/?hl=en")).toEqual({ url: "https://www.instagram.com/jane.doe", handle: "jane.doe" });
    expect(socialLink("instagram", "@Jane.Doe")).toEqual({ url: "https://www.instagram.com/jane.doe", handle: "jane.doe" });
    expect(socialLink("instagram", "instagram.com/p/abc123")).toBeNull();
    expect(socialLink("youtube", "https://www.youtube.com/@AcmeTV/videos")).toEqual({ url: "https://www.youtube.com/@acmetv", handle: "acmetv" });
    expect(socialLink("youtube", "youtube.com/channel/UCabcdefghijklmnopqrstuv")).toEqual({ url: "https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv", handle: "UCabcdefghijklmnopqrstuv" });
    expect(socialLink("youtube", "https://m.youtube.com/c/AcmeTV")).toEqual({ url: "https://www.youtube.com/c/acmetv", handle: "acmetv" });
    expect(socialLink("tiktok", "https://www.tiktok.com/@acme.co?lang=en")).toEqual({ url: "https://www.tiktok.com/@acme.co", handle: "acme.co" });
    expect(socialLink("tiktok", "@acme_co")).toEqual({ url: "https://www.tiktok.com/@acme_co", handle: "acme_co" });
    expect(socialLink("linkedin_company", "https://uk.linkedin.com/company/Acme-Inc/about/?trk=x")).toEqual({ url: "https://www.linkedin.com/company/acme-inc", handle: "acme-inc" });
    expect(socialLink("linkedin_company", "linkedin.com/in/jane")).toBeNull();
  });

  it("knows websites that aren't the business's own", () => {
    expect(websiteKind("facebook.com")).toEqual({ kind: "social", own: false });
    expect(websiteKind("m.facebook.com")).toEqual({ kind: "social", own: false });
    expect(websiteKind("uk.linkedin.com")).toEqual({ kind: "social", own: false });
    expect(websiteKind("etsy.com")).toEqual({ kind: "marketplace", own: false });
    expect(websiteKind("amazon.co.uk")).toEqual({ kind: "marketplace", own: false });
    expect(websiteKind("bit.ly")).toEqual({ kind: "shortener", own: false });
    expect(websiteKind("linktr.ee")).toEqual({ kind: "shortener", own: false });
    expect(websiteKind("yelp.com")).toEqual({ kind: "directory", own: false });
    expect(websiteKind("hugedomains.com")).toEqual({ kind: "parked", own: false });
    expect(websiteKind("acme.wordpress.com")).toEqual({ kind: "hosted", own: true });
    expect(websiteKind("acme.myshopify.com")).toEqual({ kind: "hosted", own: true });
    expect(websiteKind("wordpress.com")).toEqual({ kind: "hosted", own: false });
    expect(websiteKind("sites.google.com")).toEqual({ kind: "hosted_path", own: false });
    expect(websiteKind("acme.com")).toBeNull();
    expect(websiteKind("facebook.co")).toBeNull();
    expect(websiteKind("a.b.acme.myshopify.com")).toEqual({ kind: "hosted", own: true });
    // The import looks domains up by their last two and three labels.
    for (const d of [...WEBSITE_KINDS.keys(), ...THROWAWAY_DOMAINS, ...FREE_MAIL_DOMAINS, ...TEST_DOMAINS]) expect(d.split(".").length, d).toBeLessThanOrEqual(3);
  });
});

describe("phones", () => {
  it("adds the country code from the row's country", () => {
    expect(cleanPhone("(512) 867-5309", "US")).toMatchObject({ phone: "+15128675309", added: true, country: "US" });
    expect(cleanPhone("020 7946 0958", "GB")).toMatchObject({ phone: "+442079460958", type: "landline", added: true });
    expect(cleanPhone("07700 900123", "GB")).toMatchObject({ phone: "+447700900123", type: "mobile" });
    expect(cleanPhone("0412 345 678", "AU")).toMatchObject({ phone: "+61412345678", type: "mobile" });
    expect(cleanPhone("02 9374 4000", "AU")).toMatchObject({ phone: "+61293744000", type: "landline" });
    expect(cleanPhone("61 2 9374 4000", "AU")).toMatchObject({ phone: "+61293744000", added: false });
    expect(cleanPhone("030 1234567", "DE")).toMatchObject({ phone: "+49301234567", type: "landline" });
    expect(cleanPhone("0151 23456789", "DE")).toMatchObject({ phone: "+4915123456789", type: "mobile" });
    expect(cleanPhone("612 34 56 78", "ES")).toMatchObject({ phone: "+34612345678", type: "mobile" });
    expect(cleanPhone("416-555-2368", "CA")).toMatchObject({ phone: "+14165552368", country: "CA" });
    expect(cleanPhone("011 44 20 7946 0958", "US")).toMatchObject({ phone: "+442079460958", added: false });
    expect(cleanPhone("+44 (0)20 7946 0958", null).phone).toBeNull(); // the (0) makes it 11 digits after 44
    expect(cleanPhone("020 7946 0958", null)).toMatchObject({ phone: "02079460958", added: false });
    expect(cleanPhone("8 495 123-45-67", "RU")).toMatchObject({ phone: "+74951234567" });
  });

  it("tells the country of +1 numbers by area code", () => {
    expect(phoneCountry("+14165550000")).toBe("CA");
    expect(phoneCountry("+16045550000")).toBe("CA");
    expect(phoneCountry("+12125550000")).toBe("US");
    expect(phoneCountry("+18765550000")).toBe("JM");
    expect(phoneCountry("+17875550000")).toBe("PR");
    expect(phoneCountry("+447700900123")).toBe("GB");
    expect(phoneCountry("+3531234567")).toBe("IE");
    expect(phonePrefixInfo("44770")).toMatchObject({ country: "GB", type: "mobile", minDigits: 11, maxDigits: 12 });
  });

  it("drops fake and impossible numbers", () => {
    expect(cleanPhone("000-000-0000", "US").rejected).toBe("fake");
    expect(cleanPhone("123-456-7890", "US").rejected).toBe("fake");
    expect(cleanPhone("(555) 123-4567", "US").rejected).toBe("fake");
    expect(cleanPhone("(212) 555-0150", "US").rejected).toBe("fake");
    expect(cleanPhone("(212) 055-1234", "US").rejected).toBe("fake");
    expect(cleanPhone("1111111", null).rejected).toBe("fake");
    expect(cleanPhone("+44 1234", null).rejected).toBe("length");
    expect(cleanPhone("+61 2 9374 40000", null).rejected).toBe("length");
    expect(cleanPhone("+33 6 66 66 66 66", null).rejected).toBe("fake");
    expect(cleanPhone("12", null)).toMatchObject({ phone: null, rejected: "length" });
    expect(cleanPhone("(212) 555-0199 x12", "US").rejected).toBe("fake");
    expect(cleanPhone("(212) 555-0200", "US")).toMatchObject({ phone: "+12125550200", rejected: null });
  });
});

describe("places", () => {
  it("writes states as their codes, whichever way they're written", () => {
    expect(cleanState("Calif.")).toMatchObject({ state: "CA", country: "US" });
    expect(cleanState("California")).toMatchObject({ state: "CA", country: "US" });
    expect(cleanState("tx")).toMatchObject({ state: "TX", country: "US" });
    expect(cleanState("N.Y.")).toMatchObject({ state: "NY", country: "US" });
    expect(cleanState("Ontario")).toMatchObject({ state: "ON", country: "CA" });
    expect(cleanState("Québec")).toMatchObject({ state: "QC", country: "CA" });
    expect(cleanState("BC")).toMatchObject({ state: "BC", country: "CA" });
    expect(cleanState("New South Wales")).toMatchObject({ state: "NSW", country: "AU" });
    expect(cleanState("Vic")).toMatchObject({ state: "VIC", country: "AU" });
    expect(cleanState("WA")).toMatchObject({ state: "WA", country: "US" });
    expect(cleanState("Western Australia")).toMatchObject({ state: "WA", country: "AU" });
    expect(cleanState("NT")).toMatchObject({ state: "NT", country: null });
    expect(cleanState("GREATER LONDON")).toMatchObject({ state: "Greater London", country: null });
    expect(cleanState("Bavaria")).toMatchObject({ state: "Bavaria", country: null, fixes: [] });
    expect(stateCode("Texas")?.code).toBe("TX");
  });

  it("writes out city nicknames and fixes casing", () => {
    expect(cleanCity("NYC").city).toBe("New York");
    expect(cleanCity("LA").city).toBe("Los Angeles");
    expect(cleanCity("SF").city).toBe("San Francisco");
    expect(cleanCity("Philly").city).toBe("Philadelphia");
    expect(cleanCity("Ft. Worth").city).toBe("Fort Worth");
    expect(cleanCity("SAN JOSE").city).toBe("San Jose");
    expect(cleanCity("winston-salem").city).toBe("Winston-Salem");
    expect(cleanCity("STRATFORD-UPON-AVON").city).toBe("Stratford-upon-Avon");
    expect(cleanCity("o'fallon").city).toBe("O'Fallon");
    expect(cleanCity("Austin")).toEqual({ city: "Austin", fixes: [] });
  });

  it("formats postcodes for the US, Canada, the UK and Australia", () => {
    expect(formatPostcode("2134", "US")).toBe("02134");
    expect(formatPostcode("02134-1234", "US")).toBe("02134-1234");
    expect(formatPostcode("021341234", "US")).toBe("02134-1234");
    expect(formatPostcode("k1a0b1", "CA")).toBe("K1A 0B1");
    expect(formatPostcode("K1A-0B1", "CA")).toBe("K1A 0B1");
    expect(formatPostcode("sw1a1aa", "GB")).toBe("SW1A 1AA");
    expect(formatPostcode("M1 1AE", "GB")).toBe("M1 1AE");
    expect(formatPostcode("800", "AU")).toBe("0800");
    expect(formatPostcode("2000", "AU")).toBe("2000");
    expect(formatPostcode("75008", "FR")).toBe("75008");
    expect(formatPostcode("abc", "US")).toBe("ABC");
    expect(countryFromPostcode("K1A 0B1")).toBe("CA");
    expect(countryFromPostcode("SW1A 1AA")).toBe("GB");
    expect(countryFromPostcode("90210")).toBeNull();
  });
});

describe("nicknames", () => {
  it("knows a name's nicknames and the names a nickname is short for", () => {
    for (const [a, b] of [["Bob", "Robert"], ["Liz", "Elizabeth"], ["Bill", "William"], ["Peggy", "Margaret"], ["Jim", "James"], ["Kate", "Katherine"], ["Kate", "Catherine"], ["Dick", "Richard"], ["Ted", "Edward"], ["Jack", "John"], ["Polly", "Mary"], ["Hank", "Henry"], ["Chuck", "Charles"], ["Sally", "Sarah"]]) {
      expect(sameFirstName(a, b), `${a} ${b}`).toBe(true);
      expect(sameFirstName(b, a), `${b} ${a}`).toBe(true);
    }
    expect(sameFirstName("José", "jose")).toBe(true);
    expect(sameFirstName("Robert", "Robert Jr")).toBe(true);
    expect(nameVariants("Bob")).toEqual(expect.arrayContaining(["bob", "robert", "rob"]));
    expect(nameVariants("Bob")[0]).toBe("bob");
    expect(nameVariants("Zebulonx")).toEqual(["zebulonx"]);
    expect(nameVariants("")).toEqual([]);
  });

  it("never joins two nicknames of the same name, or names that only share an old link", () => {
    expect(sameFirstName("Ron", "Erin")).toBe(false); // both on Aaron's list
    expect(sameFirstName("Aaron", "Erin")).toBe(false);
    expect(sameFirstName("Bill", "Robert")).toBe(false);
    expect(sameFirstName("Bill", "Fred")).toBe(false);
    expect(sameFirstName("Rob", "Bill")).toBe(false);
    expect(sameFirstName("Liz", "Beth")).toBe(false); // both short for Elizabeth
    expect(sameFirstName("Jane", "John")).toBe(false);
    expect(sameFirstName("", "John")).toBe(false);
  });

  it("matches addresses and email classes through nicknames", () => {
    expect(emailNameMatch("bob.smith@acme.com", "Robert", "Smith")).toBe("high");
    expect(emailNameMatch("bsmith@acme.com", "Robert", "Smith")).toBe("high");
    expect(emailNameMatch("liz@acme.com", "Elizabeth", "Ward")).toBe("medium");
    expect(emailNameMatch("peggy.stone@acme.com", "Margaret", "Hale")).toBe("low"); // her nickname, another surname
    expect(emailClass("bob.smith@gmail.com", { companyName: "Acme Holdings", firstName: "Robert", lastName: "Smith" })).toBe("personal");
    expect(emailClass("liz@gmail.com", { companyName: "Ward Bakery", firstName: "Elizabeth", lastName: "Ward" })).toBe("personal");
  });
});

describe("industries", () => {
  it("has about 150 standard industries", () => {
    expect(INDUSTRIES.length).toBeGreaterThanOrEqual(140);
    expect(new Set(INDUSTRIES.map((i) => i.name)).size).toBe(INDUSTRIES.length);
  });

  it("maps free text to one standard industry", () => {
    const i = (s: string) => standardIndustry(s)?.name ?? null;
    expect(i("SaaS")).toBe("Software Development");
    expect(i("Computer Software")).toBe("Software Development");
    expect(i("software")).toBe("Software Development");
    expect(i("Information Technology & Services")).toBe("IT Services and IT Consulting");
    expect(i("IT services")).toBe("IT Services and IT Consulting");
    expect(i("Hospital & Health Care")).toBe("Hospitals and Health Care");
    expect(i("Marketing and Advertising")).toBe("Marketing Services");
    expect(i("Real Estate")).toBe("Real Estate");
    expect(i("Restaurants")).toBe("Restaurants");
    expect(i("Plumbing & Heating")).toBe("Specialty Trade Contractors");
    expect(i("HVAC")).toBe("Specialty Trade Contractors");
    expect(i("Dental office")).toBe("Dentists");
    expect(i("B2B SaaS platform for HR teams")).toBe("Software Development");
    expect(i("Non-Profit Organization Management")).toBe("Non-profit Organizations");
    expect(i("Accounting")).toBe("Accounting");
    expect(i("Law Practice")).toBe("Law Practice");
    expect(i("Oil & Energy")).toBe("Oil and Gas");
    expect(i("Venture Capital & Private Equity")).toBe("Venture Capital and Private Equity Principals");
    expect(i("Insurance agencies")).toBe("Insurance");
    expect(i("xyz")).toBeNull();
  });
});

describe("sizes", () => {
  it("reads employee counts into ranges and bands", () => {
    expect(parseEmployees("50-200")).toMatchObject({ min: 50, max: 200, band: "51-200" });
    expect(parseEmployees("51 to 200")).toMatchObject({ min: 51, max: 200, band: "51-200" });
    expect(parseEmployees("1k–5k")).toMatchObject({ min: 1000, max: 5000, band: "1001-5000" });
    expect(parseEmployees("1-5k")).toMatchObject({ min: 1000, max: 5000, band: "1001-5000" });
    expect(parseEmployees("10,000+")).toMatchObject({ min: 10000, max: null, band: "10001+" });
    expect(parseEmployees("10001+ employees")).toMatchObject({ min: 10001, max: null, band: "10001+" });
    expect(parseEmployees("2-10 employees")).toMatchObject({ min: 2, max: 10, band: "1-10" });
    expect(parseEmployees("250")).toMatchObject({ min: 250, max: 250, band: "201-500" });
    expect(parseEmployees("Self-employed")).toMatchObject({ min: 1, max: 1, band: "1-10" });
    expect(parseEmployees("lots")).toBeNull();
    expect(parseEmployees("50-200")?.point).toBe(100);
    expect(parseEmployees("10,000+")?.point).toBe(10001);
  });

  it("reads revenue into ranges and bands", () => {
    expect(parseRevenue("$10M")).toMatchObject({ min: 1e7, max: 1e7, band: "10M-50M" });
    expect(parseRevenue("10 million")).toMatchObject({ min: 1e7, max: 1e7, band: "10M-50M" });
    expect(parseRevenue("£2.5m")).toMatchObject({ min: 2.5e6, max: 2.5e6, band: "1M-10M" });
    expect(parseRevenue("1B")).toMatchObject({ min: 1e9, max: 1e9, band: "1B+" });
    expect(parseRevenue("$1M-$10M")).toMatchObject({ min: 1e6, max: 1e7, band: "1M-10M" });
    expect(parseRevenue("$500K")).toMatchObject({ min: 5e5, max: 5e5, band: "0-1M" });
    expect(parseRevenue("1,000,000")).toMatchObject({ min: 1e6, max: 1e6, band: "1M-10M" });
    expect(parseRevenue("Over $1B")).toMatchObject({ min: 1e9, max: null, band: "1B+" });
    expect(parseRevenue("Less than $1M")).toMatchObject({ min: 0, max: 1e6, band: "0-1M" });
    expect(parseRevenue("unknown revenue")).toBeNull();
  });
});

describe("cleanupSummary", () => {
  it("says what the clean-up did", () => {
    expect(cleanupSummary({ email_typo: 12431, throwaway_email: 3002 })).toBe("fixed 12,431 email typos, rejected 3,002 throwaway emails");
    expect(cleanupSummary({})).toBe("");
  });
});
