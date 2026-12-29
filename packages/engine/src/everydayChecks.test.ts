// The free checks of what is sent for a job and in everyday life. Each says what was found and never more than that.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

const by = (all: E.Check[]) => Object.fromEntries(all.map((c) => [c.id, c.result]));
const one = (all: E.Check[], id: string) => all.find((c) => c.id === id)!;
const CV = `# Ann Lee
Baker. ann@example.com, +44 20 7946 0000

## Work
Head baker, Larkfield, 2019 - 2024
- Cut waste by 30% with a new oven plan
Baker, Harbour Bread, 2015 - 2019

## Skills
Sourdough, stock control`;
const cv = (text: string, fields: Record<string, string> = {}): E.Check[] => { const s: E.Subject = { type: "cv", title: "Ann", text, files: [], fields }, doc = E.textDoc(text); return E.cvChecks(s, { drawn: false, total: doc.total, shown: doc.sheets.length, scanned: false, embedded: 0, hidden: 0, sheets: doc.sheets.map((p) => { const t = p.blocks.map((b) => ("text" in b ? b.text : "")).join("\n"); return { title: p.title, words: E.words(t), text: t, smallest: null }; }) }); };

describe("a CV", () => {
  it("passes a short one with a way to reach its person, years and a result", () => expect(by(cv(CV))).toMatchObject({ cvLength: "pass", contact: "pass", dates: "pass", results: "pass", private: "pass" }));
  it("is told what isn't there", () => {
    const c = cv("Ann Lee, baker.\nI bake bread and I like people.");
    expect(by(c)).toMatchObject({ contact: "warning", dates: "warning", results: "warning" });
    expect(one(c, "contact").detail).toBe("No email address or phone number was found.");
  });
  it("names the words of the ad that aren't in it, and none that are", () => {
    const c = one(cv(CV, { ad: "We look for a baker with sourdough and pastry experience. Food safety certificate needed. Pastry every morning." }), "ad");
    expect(c.result).toBe("warning");
    expect(c.examples).toContain("pastry");
    expect(c.examples).toContain("certificate");
    expect(c.examples.join()).not.toMatch(/sourdough|baker|\bwith\b|\band\b/);
    expect(by(cv(CV))).not.toHaveProperty("ad");
  });
  it("says that private details are there, once and without judging them", () => {
    const c = one(cv(`${CV}\n\nDate of birth: 3 May 1990\nMarital status: married\nNationality: British`), "private");
    expect(c.result).toBe("warning");
    expect(c.detail).toBe("It gives a date of birth, a marital status and a nationality. Most employers don’t need these.");
    expect(one(cv(CV), "private").detail).toBe("No age, family, origin, faith or health was found, going by the usual words for them. climbOS doesn’t look for a photo.");
  });
  it("doesn't take a job for a private detail", () => {
    for (const line of ["Registered nurse, disability services", "Managed the married quarters", "Taught children aged 5 to 9", "Religious studies teacher", "Age UK, volunteer"]) expect([line, one(cv(`${CV}\n${line}`), "private").result]).toEqual([line, "pass"]);
  });
  it("doesn't claim to have read a scan", () => {
    const c = E.cvChecks({ type: "cv", title: "Ann", files: [], fields: { ad: "Baker with pastry" } }, { drawn: true, total: 1, shown: 1, scanned: true, embedded: 0, hidden: 0, sheets: [{ title: "", words: 0, text: "", smallest: null }] });
    for (const id of ["contact", "dates", "results", "ad", "private"]) expect(one(c, id).result).toBe("notChecked");
  });
});
it("an application says its job in the subject line, and is short", () => {
  expect(by(E.applicationChecks({ subject: "Application for Baker", text: "Dear Sam, I baked for six years. My CV: ann.example/cv. Ann, 020 7946 0000" }, "Baker"))).toMatchObject({ jobNamed: "pass", mailLength: "pass", reach: "pass" });
  const bad = E.applicationChecks({ subject: "Hello", text: "word ".repeat(500) }, "Baker");
  expect(by(bad)).toMatchObject({ jobNamed: "warning", mailLength: "warning", reach: "warning" });
  // Without a job named by the person there is nothing to hold it to.
  expect(by(E.applicationChecks({ subject: "Hello", text: "Hi" }, ""))).not.toHaveProperty("jobNamed");
});
describe("an invitation", () => {
  it("has a day, a time, a place and a way to answer", () => expect(by(E.invitationChecks("Join us on Saturday 14 June at 3 pm at 12 Mill Lane, Leeds. RSVP by 1 June to ann@example.com."))).toEqual({ day: "pass", time: "pass", place: "pass", answer: "pass" }));
  it("is told what is missing", () => expect(by(E.invitationChecks("You are invited to our party! It will be fun."))).toEqual({ day: "warning", time: "warning", place: "warning", answer: "warning" }));
  it("reads other ways to write them", () => {
    for (const t of ["on 14.06.2027", "June 14th", "this Friday", "tomorrow", "2027-06-14"]) expect([t, by(E.invitationChecks(t)).day]).toEqual([t, "pass"]);
    for (const t of ["15:30", "at noon", "half past six", "7pm", "from 6 o’clock"]) expect([t, by(E.invitationChecks(t)).time]).toEqual([t, "pass"]);
    for (const t of ["at our house", "Venue: Town Hall", "Where: the park", "on Zoom"]) expect([t, by(E.invitationChecks(t)).place]).toEqual([t, "pass"]);
    for (const t of ["Let me know if you can come", "Please reply by Friday", "RSVP"]) expect([t, by(E.invitationChecks(t)).answer]).toEqual([t, "pass"]);
  });
  it("can't read a picture", () => expect(E.invitationChecks("", true).every((c) => c.result === "notChecked")).toBe(true));
});
describe("a fundraiser", () => {
  it("says who, how much and what for", () => expect(by(E.fundraiserChecks("I'm Ann, and I raise £3,000 for my neighbour Tom. The money pays for a wheelchair ramp."))).toEqual({ who: "pass", sum: "pass", use: "pass" }));
  it("is told what is missing", () => expect(by(E.fundraiserChecks("Please help us with this. We are asking all of you because it is hard for them, and every little counts."))).toEqual({ who: "warning", sum: "warning", use: "warning" }));
});
it("a message says how long it is", () => {
  expect(by(E.messageChecks("Can we talk tonight?"))).toEqual({ messageLength: "pass" });
  expect(by(E.messageChecks("word ".repeat(300)))).toEqual({ messageLength: "warning" });
});
it("a speech says how long it takes", () => {
  const c = one(E.KINDS.speech!.checks({ type: "speech", title: "", files: [], fields: {}, text: "We thank you all for coming here. ".repeat(100) }), "length");
  expect(c.detail).toBe("700 words, about 5 minutes to say.");
});
it("no check here ever lowers a grade", () => {
  const all = [...cv("x"), ...E.applicationChecks({ subject: "", text: "" }, "Baker"), ...E.invitationChecks("x"), ...E.fundraiserChecks("x"), ...E.messageChecks("x")];
  for (const c of all) expect([c.id, c.weight, c.result === "fail"]).toEqual([c.id, 0, false]);
});
describe("private details in a CV, however they are written", () => {
  const told = (t: string) => { const c = one(cv(t), "private"); return [c.result, c.detail] as const; };
  const all = "Most employers don’t need these.";
  it("finds them in the usual layouts of an English one", () => {
    expect(told("Ann Lee | Born 12/03/1985 | Married | British\nI am the baker of the Mill, 2015 to 2020, ann@example.com. Age 39. Christian.")).toEqual(["warning", `It gives a date of birth, an age, a marital status, a nationality and a faith. ${all}`]);
    expect(told(`${CV}\nMarried, two children`)).toEqual(["warning", `It gives a marital status and children. ${all}`]);
    expect(told(`${CV}\nNationality\nBritish`)[1]).toContain("a nationality");
  });
  it("finds them in the languages where such details are usual", () => {
    for (const [t, what] of [
      ["Lebenslauf\nName: Eva Klein\nGeburtsdatum: 12.03.1985\nFamilienstand: verheiratet, zwei Kinder\nStaatsangehörigkeit: deutsch\nKonfession: katholisch\nE-Mail: eva@example.com\n2015 bis 2020 Bäckerin in Kiel", "a date of birth, a marital status, children, a nationality and a faith"],
      ["Eva Klein, geboren am 12. März 1985 in Kiel, ledig\nIch bin Bäckerin und arbeite in der Mühle.", "a date of birth and a marital status"],
      ["Marie Dupont\nNée le 12 mars 1985, mariée, deux enfants\nNationalité : française\n2015 à 2020 : boulangère", "a date of birth, a marital status, children and a nationality"],
      ["Marie Dupont, 34 ans, célibataire\nJe suis boulangère à la Mairie.", "an age and a marital status"],
      ["Lucía Pérez\nFecha de nacimiento: 12/03/1985\nEstado civil: casada\nNacionalidad: española", "a date of birth, a marital status and a nationality"],
      ["Marco Rossi\nNato a Roma il 12/03/1985\nStato civile: coniugato, 2 figli\nCittadinanza italiana", "a date of birth, a marital status, children and a nationality"],
      ["Jan de Vries\nGeboortedatum: 12-03-1985\nBurgerlijke staat: gehuwd\nNationaliteit: Nederlandse", "a date of birth, a marital status and a nationality"],
      ["Ana Souza\nData de nascimento: 12/03/1985\nEstado civil: solteira\nBrasileira, 38 anos", "a date of birth, an age, a marital status and a nationality"],
    ] as const) expect([t, ...told(t)]).toEqual([t, "warning", `It gives ${what}. ${all}`]);
  });
  it("never calls it clean when it can't know", () => {
    expect(told("Eva Klein\nIch bin Bäckerin und arbeite seit 2015 in der Mühle.")).toEqual(["notChecked", "climbOS found none of the usual words for them in this language, and can miss some. Look through it yourself."]);
    expect(told("Åsa Berg\nJag är bagare och har varit det i tio år.")[0]).toBe("notChecked");
    expect(told("Ann Lee\nBaker, Mill")).toEqual(["notChecked", "climbOS couldn’t tell which language this is in. It found none of the usual words for them, and can miss some. Look through it yourself."]);
    expect(told("Åsa Berg\nJag är bagare och har varit det i tio år.")[1]).toBe("climbOS doesn’t know the words for them in this language. Look through it yourself.");
    const s: E.Subject = { type: "cv", title: "Ann", files: [], fields: {} }, c = E.cvChecks(s, { drawn: true, total: 9, shown: 4, scanned: false, embedded: 0, hidden: 0, sheets: [{ title: "", words: 20, text: CV, smallest: null }] });
    expect(one(c, "private")).toMatchObject({ result: "notChecked", detail: "Only a part of it was read, and nothing of the kind was found there." });
  });
  it("still finds an age and a birth beside the name of the person", () => {
    for (const [line, what] of [["Ann Lee, aged 39", "an age"], ["Ann Lee (39 years old)", "an age"], ["Age: 39", "an age"], ["Age 39", "an age"], ["Alter: 39 Jahre", "an age"], ["Ann Lee (born 1985)", "a date of birth"], ["Ann Lee, born 12 March 1985", "a date of birth"], ["Born: 12 March 1985", "a date of birth"], ["Married, age 39", "an age and a marital status"], ["Religion: katholisch", "a faith"], ["Religion: none", "a faith"]] as const) expect([line, told(`${CV}\n${line}`)[1]]).toEqual([line, `It gives ${what}. Most employers don’t need ${what.includes(" and ") ? "these" : "this"}.`]);
  });
  it("doesn't take other things for one", () => {
    for (const line of ["Cared for residents aged 80, in two homes", "Restored a mill that was 90 years old", "Languages: English | French | German", "10 years with a family, two children, in Leeds", "Teacher of Christian ethics", "Founded a charity born in 2012", "Single point of contact for 40 shops", "Sold British wool, single and double knits", "Took part in the Christian Aid week", "Taught maths to pupils (aged 16)", "Coach of a youth team, age 12", "Age 16 maths group", "Looked after a boy, 16 years old", "Wrote a life of John Smith, born 12 March 1940", "Biography of a singer (born 1958)", "Religion: distinction", "Religion: A-level", "Race: finished the Leeds marathon", "Height safety certificate"]) expect([line, told(`${CV}\n${line}`)[0]]).toEqual([line, "pass"]);
    for (const line of ["10 ans d’expérience en boulangerie", "Responsable de 12 enfants de 3 à 5 ans", "Ledige Schrauben sortiert", "Größe des Teams: 12", "Religion: sehr gut", "Religion: Leistungskurs", "Religion: très bien", "Professeur de religion"]) expect([line, told(`Je suis boulangère et je travaille dans une école.\n${line}`)[0]]).toEqual([line, "notChecked"]);
  });
});
describe("a text in another language", () => {
  it("gets no warning for what English words didn't find", () => {
    for (const t of ["Hoi allemaal! Het feest is op zaterdag 12 juni om 18.00 uur in ons huis, Dorpsstraat 5. Laat ons weten of je komt.", "Hei! Vi feirer bursdag lørdag 12. juni kl. 18 i Storgata 5. Gi beskjed om du kommer, vi gleder oss for dette.", "Ciao a tutti! Vi aspettiamo sabato 12 giugno alle 18 in via Roma 5 per festeggiare. Fateci sapere se venite."])
      expect([t, E.invitationChecks(t).filter((c) => c.result === "warning").map((c) => c.id)]).toEqual([t, []]);
    expect(E.fundraiserChecks("Vi samler inn til Kari og huset i Storgata. Alt går til et nytt tak for henne.").filter((c) => c.result === "warning")).toEqual([]);
  });
  it("an application's job is known in the other form of its word, and in letters without spaces", () => {
    const named = (subject: string, role: string) => one(E.applicationChecks({ subject, text: "Hallo" }, role), "jobNamed").result;
    expect(named("Bewerbung als Bäckerin", "Bäcker (m/w/d)")).toBe("pass");
    expect(named("デザイナー応募", "デザイナー")).toBe("pass");
    expect(named("Bewerbung für die Stelle", "Bäcker für die Filiale")).toBe("warning");
    expect(named("Application for Barista", "Baker")).toBe("warning");
  });
});
describe("an English invitation", () => {
  it("knows times without a colon and places by their name", () => {
    for (const t of ["on 12 June at 18.30", "from 2 to 5 at the park", "2–5 pm", "between 3 and 6", "It starts at 7."]) expect([t, by(E.invitationChecks(t)).time]).toEqual([t, "pass"]);
    for (const t of ["St Mary’s Church, High Street, Kendal", "We meet at Riverside Park", "Dinner is at Bella Italia"]) expect([t, by(E.invitationChecks(t)).place]).toEqual([t, "pass"]);
    for (const t of ["You are invited to our party from 2 to 5 June. Will you come?", "We are at 12 Mill Lane and you are all welcome."]) expect([t, by(E.invitationChecks(t)).time]).toEqual([t, "warning"]);
    for (const t of ["You are all invited to our party at Easter.", "Will you join us in June for this?"]) expect([t, by(E.invitationChecks(t)).place]).toEqual([t, "warning"]);
  });
  it("a fundraiser may name a dog, a bill and what the sum is for", () => {
    expect(by(E.fundraiserChecks("Our dog Biscuit needs surgery. The vet bill is $3,200 and we are raising it by May."))).toEqual({ who: "pass", sum: "pass", use: "pass" });
    expect(by(E.fundraiserChecks("Help Sarah after the fire. We need £5,000 for a new roof."))).toEqual({ who: "pass", sum: "pass", use: "pass" });
  });
});
