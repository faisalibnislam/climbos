// Exports of reviews and surveys, in the ways shops and tools write them. Nobody's name stays, and no row of a table is taken for its headings or the other way round.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

const read = (t: string, table = true) => E.readVoices(t, table);

describe("columns that say who wrote", () => {
  it("are left out in every usual export", () => {
    for (const [t, voices] of [
      ["Review Created (UTC),Review Username,Review User Email,Reference Id,Review Title,Review Content,Review Stars\n2026-12-01,Eva Klein,eva@x.de,A1,Great,The zip broke after a week,2", ["(Review Title) Great\n(Review Content) The zip broke after a week\n(Review Stars) 2"]],
      ["Id,Requester,Requester email,Subject,Description\n12,Eva Klein,eva@x.de,Zip,The zip broke after a week", ["(Subject) Zip\n(Description) The zip broke after a week"]],
      ["Buyer name,Order,Comment\nEva Klein,#1234,Too small", ["Too small"]],
      ["Kunde;Datum;Bewertung\nEva Klein;01.02.2026;Zu klein\nMax Müller;02.02.2026;Die Jacke ist warm und hält", ["Zu klein", "Die Jacke ist warm und hält"]],
      ["Vor- und Nachname;E-Mail-Adresse;Bestellnummer;Kundenmeinung\nEva Klein;eva@x.de;4711;Zu klein", ["Zu klein"]],
      ["Client;Date;Commentaire\nMarie Dupont;01/02/2026;Trop petit\nPaul Martin;02/02/2026;Très chaude, merci beaucoup", ["Trop petit", "Très chaude, merci beaucoup"]],
      ["Horodateur;Prénom;Avis client\n01/02/2026;Marie;Trop petit", ["Trop petit"]],
      ["Cliente;Fecha;Comentario\nLucía Pérez;01/02/2026;Muy pequeña\nJuan Gil;02/02/2026;Es muy cálida y dura", ["Muy pequeña", "Es muy cálida y dura"]],
      ["Marca temporal,Nombre del cliente,Opinión\n1,Lucía Pérez,Muy pequeña", ["Muy pequeña"]],
      ["Nome e cognome;Data;Recensione\nMarco Rossi;01/02/2026;Troppo piccola", ["Troppo piccola"]],
      ["Klantnaam;Datum;Beoordeling\nJan de Vries;01-02-2026;Te klein", ["Te klein"]],
      ["Nome do cliente;Data;Comentário\nAna Souza;01/02/2026;Muito pequena", ["Muito pequena"]],
    ] as const) expect([t, read(t).voices]).toEqual([t, voices]);
  });
  it("are told by their headings, so that somebody can check", () => {
    expect(read("Kunde;Datum;Bewertung\nEva Klein;01.02.2026;Zu klein").columns).toEqual(["Kunde", "Datum"]);
    expect(read("Great.\n\nBad.", false).columns).toEqual([]);
  });
  it("don't take a product, a type or what customers said along", () => {
    expect(read("Product name,Customer type,Customer feedback\nTrail Jacket,New,Too small").voices).toEqual(["(Product name) Trail Jacket\n(Customer type) New\n(Customer feedback) Too small"]);
    // Here "User" is what the user wrote.
    expect(read("User,Bot\nMy zip broke after only a week,We are sorry about that\nWhere is my parcel right now,On its way").voices[0]).toContain("My zip broke after only a week");
  });
  it("work in pasted text and for a program too", () => {
    expect(read("Kunde;Datum;Bewertung\nEva Klein;01.02.2026;Zu klein\nMax Müller;02.02.2026;Zu groß", false).voices).toEqual(["Zu klein", "Zu groß"]);
    expect(read("Is it good?, yes\nToo small, sent back\nLate, sad", false).voices).toHaveLength(3);
  });
});
describe("a file without known headings", () => {
  it("a column of nothing but names goes", () => {
    expect(read("Eva Klein,Too small\nBob Lee,Warm and it lasts for years")).toMatchObject({ voices: ["Too small", "Warm and it lasts for years"], columns: ["a column of names"] });
    expect(read("Person,Said\nEva Klein,Too small\nBob Lee,Warm and it lasts for years").voices).toEqual(["Too small", "Warm and it lasts for years"]);
  });
  it("a first row of short cells is headings when the rows under it are of another kind", () => {
    expect(read("Filiale;Punkte;Was war\nKiel;3;Die Bedienung war langsam und unfreundlich\nBonn;5;Alles war sauber und schnell").voices).toEqual(["(Filiale) Kiel\n(Punkte) 3\n(Was war) Die Bedienung war langsam und unfreundlich", "(Filiale) Bonn\n(Punkte) 5\n(Was war) Alles war sauber und schnell"]);
  });
  it("and is somebody's words when they aren't", () => { expect(read("Great jacket, love it\nToo small, sent back").voices).toHaveLength(2); });
});
it("never says that nothing personal is there", () => {
  const none = { emails: 0, phones: 0, cards: 0, numbers: 0, addresses: 0, links: 0, names: 0 };
  expect(E.removedLine(none)).toBe("Nothing was taken out.");
  expect(E.voicesRemoved({ removed: none, columns: ["Kunde", "Datum"] })).toBe("Columns left out: Kunde and Datum. Nothing else was taken out.");
  expect(E.voicesRemoved({ removed: { ...none, emails: 1 }, columns: [] })).toBe("Removed: 1 email address.");
  expect(E.voicesRemoved({ removed: { ...none, emails: 1 }, columns: ["Name"] })).toBe("Column left out: Name. Removed: 1 email address.");
});
