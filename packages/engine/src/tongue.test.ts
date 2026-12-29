import { expect, test } from "vitest";
import { inEnglish } from "./adChecks.ts";
import * as E from "./index.ts";
import { otherTongue, tongueOf } from "./tongue.ts";

test("knows a language by its small words, in short texts too", () => {
  for (const [id, t] of [
    ["en", "You are invited to our party! It will be fun."], ["en", "Ann Lee, baker.\nI bake bread and I like people."], ["en", "Help Sarah rebuild after the fire."], ["en", "Our jacket is back."],
    ["de", "Unsere neue Jacke ist da.\nWarm, leicht und aus Wolle. Jetzt ansehen!"], ["de", "Die Jacke ist warm."], ["de", "Liebe Freunde, wir feiern am Samstag, den 12. Juni um 18 Uhr in der Hauptstraße 5."],
    ["nl", "Hoi allemaal! Het feest is op zaterdag 12 juni om 18.00 uur in ons huis, Dorpsstraat 5. Laat ons weten of je komt."], ["no", "Hei! Vi feirer bursdag lørdag 12. juni kl. 18 i Storgata 5. Gi beskjed om du kommer, vi gleder oss for dette."],
    ["no", "Kære alle, vi holder fest på lørdag, og I er alle inviteret til at komme hjem til os."], ["sv", "Välkommen till vår fest på lördag! Säg till om du kommer."],
    ["fr", "Notre veste est de retour, à 289 €, pour vous."], ["es", "Nuestra chaqueta ha vuelto. Queremos que la veas."], ["it", "Aiutiamo Marco! Servono 5.000 € per i lavori in casa sua dopo l'incendio."], ["pt", "A festa é no sábado, na nossa casa. Você vem?"],
    ["pl", "Zapraszamy na nasze urodziny, które są w sobotę."], ["other", "Мы рады сообщить, что наша куртка вернулась."],
  ] as const) expect([t, tongueOf(t)]).toEqual([t, id]);
});
test("says nothing of a text without small words", () => {
  for (const t of ["", "5 June, 7pm", "Shop Now", "Jacke, Hose, Hemd"]) expect([t, tongueOf(t)]).toEqual([t, null]);
});
test("one English name in a text of another language doesn't make it English", () => {
  expect(inEnglish(["Wir backen für The Mill und für euch. Kommt gern vorbei, wir sind jeden Tag da."])).toBe(false);
  expect(inEnglish(["Get your free coffee"])).toBe(true);
  expect(inEnglish(["Bread and jam"])).toBe(true);
});
test("lists of English words pass no text in another language", () => {
  const ad = (headlines: string, descriptions: string): E.Subject => ({ type: "searchAd", title: "", files: [], fields: { term: "klempner berlin", headlines, descriptions, finalUrl: "https://a.example/" } }), of = (s: E.Subject) => Object.fromEntries(E.KINDS.searchAd!.checks(s).map((c) => [c.id, c.result]));
  expect(of(ad("Klempner in Berlin\nDer beste Preis\nWir kommen heute", "Wir sind in einer Stunde bei dir.\nDie Nummer eins in Berlin."))).toMatchObject({ superlatives: "notChecked", restricted: "notChecked" });
  expect(of(ad("Plumber in Berlin\nFair prices\nWe come today", "We are with you in an hour.\nCall us."))).toMatchObject({ superlatives: "pass", restricted: "pass" });
});
test("a page's own word for its language is held against its text", () => {
  const de = "Wir backen jeden Morgen Brot in einem kleinen Laden, und ihr könnt es bei uns abholen.", en = "We bake bread every morning in a small shop, and you can pick it up here.", da = "Vi bager brød hver morgen, og I kan hente det hos os. Det er godt for alle.";
  expect([otherTongue(de, "en"), otherTongue(en, "de-DE"), otherTongue(de, "de"), otherTongue(en, "en-GB"), otherTongue(da, "da"), otherTongue(da, "nb")]).toEqual(["German", "English", null, null, null, null]);
  // A language this doesn't know, or a text that shows none, proves nothing.
  expect([otherTongue(de, "nds"), otherTongue(de, ""), otherTongue("Brot, Kuchen", "en")]).toEqual([null, null, null]);
});
