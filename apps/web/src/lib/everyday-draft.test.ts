// The forms for jobs and everyday life: what is asked first, what is sent, and that testing one again fills in the same form.
import { describe, expect, it } from "vitest";
import type { Setup, Subject } from "@climbos/engine";
import { blank, type Draft, type DraftSubject } from "@/screens/app";
import { everydayAgain, everydayStart, everydayWhy, visitAgain } from "./everyday-draft";
import { homeOf, NO_PROJECTS } from "./home";
import { pickType } from "./pick-type";
import { usualReaders } from "./readers";
import { playsOn } from "./social-draft";
import { searchTypes } from "./type-search";

const of = (type: DraftSubject["type"], over: Partial<DraftSubject> = {}): Draft & { subject: DraftSubject } => ({ ...blank(), type, subject: { type, title: "", text: "", files: [], fields: {}, ...over } });
const picture = { key: "p", id: "p1", name: "card.png", mime: "image/png", size: 9, progress: 1 };

describe("what is still missing", () => {
  it("asks for one thing at a time", () => {
    expect(everydayWhy(of("portfolio"))).toBe("Type the portfolio’s address.");
    expect(everydayWhy(of("portfolio", { link: "not one" }))).toBe("Check the address.");
    expect(everydayWhy(of("portfolio", { link: "annlee.example" }))).toBeNull();
    expect(everydayWhy(of("fundraiser"))).toBe("Type the fundraiser’s address.");
    expect(everydayWhy(of("fundraiser", { fields: { from: "text" } }))).toBe("Add the fundraiser’s address, or its text or a picture.");
    expect(everydayWhy(of("message"))).toBe("Type or paste the message.");
    expect(everydayWhy(of("message", { text: "Hi" }))).toBeNull();
    expect(everydayWhy(of("application"))).toBe("Add the subject line.");
    expect(everydayWhy(of("application", { title: "Baker", text: "Hi", fields: { fromAddress: "ann@example.com" } }))).toBeNull();
    expect(everydayWhy(of("invitation", { fields: { form: "card" } }))).toBe("Add a picture of the card or type its text.");
    expect(everydayWhy(of("invitation", { fields: { form: "card" }, files: [picture] }))).toBeNull();
  });
});
describe("what is sent", () => {
  it("a portfolio and a fundraiser on the web are their address", () => {
    expect(everydayStart(of("portfolio", { link: "annlee.example" })).subject).toEqual({ type: "portfolio", title: "", link: "https://annlee.example", files: [], fields: {} });
    expect(homeOf(of("portfolio", { link: "annlee.example/work" }), NO_PROJECTS)).toMatchObject({ project: "annlee.example" });
  });
  it("only what fits the way it is met", () => {
    const s = of("message", { title: "About Friday", text: "I can't lend you the car.\nSorry", fields: { form: "phone", inbox: "work", fromName: "Ann", fromAddress: "ann@example.com", to: "My brother" } });
    expect(everydayStart(s).subject).toEqual({ type: "message", title: "I can't lend you the car.", text: "I can't lend you the car.\nSorry", files: [], fields: { form: "phone", fromName: "Ann", to: "My brother" } });
    s.subject.fields!.form = "email";
    expect(everydayStart(s).subject).toMatchObject({ title: "About Friday", fields: { form: "email", inbox: "work", fromAddress: "ann@example.com", format: "text" } });
  });
});
it("a message is read on a phone unless it is an email", () => {
  expect(playsOn(of("message"))).toEqual({ devices: "phone", why: "It comes in on their phone." });
  expect(playsOn(of("message", { fields: { form: "email" } }))).toEqual({ devices: "mixed" });
});
it("fills in the same form again", () => {
  const s = { type: "message", title: "Hi", text: "Hi", files: [], fields: { form: "phone", fromName: "Ann", brand: "x.example" } } as Subject;
  expect(everydayAgain(s)).toEqual({ type: "message", title: "", text: "Hi", files: [], fields: { form: "phone", fromName: "Ann" } });
  expect(visitAgain({ url: "https://annlee.example/", siteAs: "portfolio" } as Setup)?.subject).toMatchObject({ type: "portfolio", link: "https://annlee.example/" });
  expect(visitAgain({ url: "https://annlee.example/" } as Setup)).toBeNull();
});
it("starts with people who fit", () => {
  expect(["application", "cv", "portfolio"].map((t) => usualReaders(t as "cv").set)).toEqual(["hiring", "hiring", "hiring"]);
  expect(usualReaders("jobPost").set).toBe("job-seekers");
  expect(["message", "speech", "invitation", "fundraiser"].map((t) => usualReaders(t as "message").set)).toEqual(["built-in", "built-in", "built-in", "built-in"]);
  expect(usualReaders("message").why).toMatch(/close to you/);
  expect(pickType(blank(), "cv").set).toBe("hiring");
});
it("is found by what people call it", () => {
  for (const [typed, type] of [["resume", "cv"], ["cover letter", "application"], ["wedding toast", "speech"], ["gofundme", "fundraiser"], ["save the date", "invitation"], ["breakup text", "message"], ["behance", "portfolio"]] as const) expect([typed, searchTypes(typed).types[0]]).toEqual([typed, type]);
});
