// Buyer titles ("Who usually decides") against people's job titles, across functions, industries and languages.
import { describe, expect, it } from "vitest";
import { pickDecisionMaker, type ContactLite, type Offer } from "./offers";
import { matchBuyerTitle, titleFits, titleFunctions } from "./titles";

describe("titleFits", () => {
  it("matches by function, not by level", () => {
    expect(titleFits("Head of People", "HR Manager")).toBe(true);
    expect(titleFits("Head of People", "Chief People Officer")).toBe(true);
    expect(titleFits("Head of People", "People & Culture Lead")).toBe(true);
    expect(titleFits("Head of People", "Talent Acquisition Partner")).toBe(true);
    expect(titleFits("Head of People", "Head of Marketing")).toBe(false);
    expect(titleFits("Head of People", "Head of Operations")).toBe(false);
    expect(titleFits("HR Director", "Human Resources Business Partner")).toBe(true);
    expect(titleFits("Marketing Director", "Head of Brand")).toBe(true);
    expect(titleFits("Marketing Director", "Sales Director")).toBe(false);
    expect(titleFits("Finance Director", "CFO")).toBe(true);
    expect(titleFits("Finance Director", "Financial Controller")).toBe(true);
    expect(titleFits("IT Manager", "Head of IT")).toBe(true);
    expect(titleFits("IT Manager", "IT-Leiter")).toBe(true);
    expect(titleFits("IT Manager", "Site Manager")).toBe(false);
  });

  it("reads French, German and Spanish titles", () => {
    expect(titleFits("Head of People", "Personalleiterin")).toBe(true);
    expect(titleFits("Head of People", "Leiter Personal")).toBe(true);
    expect(titleFits("HR Director", "Directrice des ressources humaines")).toBe(true);
    expect(titleFits("HR Director", "DRH")).toBe(true);
    expect(titleFits("HR Manager", "Directora de Recursos Humanos")).toBe(true);
    expect(titleFits("Marketing Manager", "Marketingleiter")).toBe(true);
    expect(titleFits("Marketing Manager", "Jefe de Marketing")).toBe(true);
    expect(titleFits("Purchasing Manager", "Responsable des achats")).toBe(true);
    expect(titleFits("Purchasing Manager", "Leiterin Einkauf")).toBe(true);
  });

  it("treats running the business as one function", () => {
    expect(titleFits("Managing Director", "CEO")).toBe(true);
    expect(titleFits("Owner", "Founder & Managing Director")).toBe(true);
    expect(titleFits("Managing Director", "Geschäftsführerin")).toBe(true);
    expect(titleFits("Managing Director", "Gerente General")).toBe(true);
    expect(titleFits("Managing Director", "Chief Marketing Officer")).toBe(false);
    expect(titleFits("General Manager", "General Counsel")).toBe(false);
  });

  it("falls back to the title's own words without its level", () => {
    expect(titleFits("Practice Manager", "Practice Director")).toBe(true);
    expect(titleFits("Head of Fleet", "Fleet Manager")).toBe(true);
    expect(titleFits("Practice Manager", "Office Manager")).toBe(false);
    expect(titleFits("Head of", "Head of Marketing")).toBe(false);
    expect(titleFits("", "HR Manager")).toBe(false);
  });

  it("names a title's functions", () => {
    expect([...titleFunctions("Head of People and Culture")]).toEqual(["people"]);
    expect([...titleFunctions("Managing Director")]).toEqual(["general"]);
    expect([...titleFunctions("VP of Sales")]).toEqual(["sales"]);
    expect(titleFunctions("Personal Assistant").has("people")).toBe(false);
    expect(titleFunctions("IT Support Engineer").has("customer")).toBe(false);
  });
});

describe("pickDecisionMaker with buyer titles", () => {
  const offer = (buyerTitles: string[]): Offer => ({ id: "o", name: "Recruitment marketing", problems: [], industries: [], signals: [], buyerTitles });
  const c = (id: string, role: string, seniority: string | null = null): ContactLite => ({ id, name: `Fixture Person ${id}`, role, seniority, email: null });

  it("goes to the HR lead over a more senior person in another function", () => {
    const dm = pickDecisionMaker([c("1", "Head of Marketing", "director"), c("2", "People Partner", "manager")], offer(["Head of People"]));
    expect(dm).toMatchObject({ contactId: "2", why: 'Title matches "Head of People", who usually decides' });
  });

  it("goes to the most senior person when no title fits", () => {
    const dm = pickDecisionMaker([c("1", "Head of Marketing", "director"), c("2", "General Manager", "owner")], offer(["Head of People", "HR Manager"]));
    expect(dm?.contactId).toBe("2");
  });

  it("names the first buyer title that fits", () => {
    expect(matchBuyerTitle(["Finance Director", "Head of People"], "Personalleiter")).toBe("Head of People");
  });
});
