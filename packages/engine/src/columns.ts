// The columns of an export of reviews, a survey or support messages: which row has their headings, and which of them say who wrote and when, and nothing about what somebody thinks.
// In the languages that shops and tools here write their exports in. Where it can't tell, a column stays, unless it holds nothing but names.
import { onlyName } from "./scrub.ts";

const set = (t: string) => new Set(t.split(/\s+/));
/** A person's name or a way to reach them, whatever stands beside it. */
const SELF = set(`name names username usernames nickname fullname firstname lastname surname email emails mail mails phone telephone mobile requester reviewer author authors
  vorname nachname benutzername nutzername kundenname telefon telefonnummer handynummer rezensent rezensentin verfasser verfasserin nom prenom pseudo courriel portable auteur auteure nombre nombres apellido apellidos correo telefono movil autor autora
  nome cognome cognomi nominativo cellulare autore naam voornaam achternaam klantnaam gebruikersnaam telefoon telefoonnummer recensent sobrenome apelido telefone celular`);
/** Somebody who can own more than a name: "Customer" is who wrote, and "Customer feedback" is what they wrote. */
const WHOSE = set("customer customers client clients user users buyer buyers contact person member guest patient sender kunde kunden kundin nutzer benutzer kaufer kauferin besteller absender acheteur acheteuse utilisateur utilisatrice expediteur cliente clientes usuario utilizador comprador compradora remitente acquirente utente mittente klant koper gebruiker afzender remetente");
const WHEN = set("date dates time timestamp created updated submitted started completed datum uhrzeit zeitstempel erstellt eingegangen heure horodateur fecha hora temporal ora tijd tijdstempel carimbo cronologiche");
/** Numbers and addresses of theirs. */
const NUMBERED = set("id ids nr number no nummer numero order orders bestellnummer auftragsnummer kundennummer bestellung commande pedido ordine encomenda bestelling reference referenz ref ip url link address adresse anschrift direccion indirizzo adres morada endereco street strasse rue calle via straat rua zip postcode plz city stadt ort ville ciudad citta plaats cidade");
const GLUE = set("of the s your ihr ihre der des die das del della dello dell de du di da do dos la le el il van het und and et y e en vor first last full am at on utc gmt zip code postal postale marca data informazioni von n #");
/** What isn't a person, so its name and number stay: "Product name". */
const THING = set("product products item article store shop brand company plan campaign event course feature category page project variant model tag team produkt artikel marke filiale firma geschaft produit magasin marque producto tienda articulo prodotto negozio winkel merk produto loja");
/** What they said. */
const SAID = set(`review reviews comment comments feedback text message messages body content answer answers response responses note notes description rating ratings stars score nps title subject like likes dislike dislikes pros cons language question reason summary opinion experience
  bewertung bewertungen kommentar kommentare rezension rezensionen nachricht antwort antworten meinung kundenmeinung kundenbewertung kundenfeedback sterne titel beschreibung anmerkung anmerkungen betreff vorteile nachteile avis commentaire commentaires reponse reponses remarque remarques etoiles titre sujet texte
  resena resenas opiniones comentario comentarios mensaje respuesta valoracion estrellas puntuacion titulo asunto texto recensione recensioni commento commenti messaggio risposta valutazione stelle titolo oggetto testo opinione beoordeling beoordelingen opmerking opmerkingen bericht antwoord sterren onderwerp tekst recensie reactie avaliacao avaliacoes mensagem resposta estrelas opiniao`);
/** "Review Username" and "reviewUsername" are the same two words. Accents and brackets are left out. */
const wordsOf = (head: string) => head.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").normalize("NFD").replace(/\p{M}/gu, "").replace(/ß/g, "ss").toLowerCase().match(/[\p{L}\p{N}]+|#/gu) ?? [];
const asks = (head: string) => /[?？]\s*$/.test(head), many = (cell: string) => cell.split(/\s+/).filter(Boolean).length;

/** Whether a heading says who, when or where, and not what somebody thinks. */
export function saysWho(head: string): boolean {
  const all = wordsOf(head);
  if (!all.length || all.length > 7 || asks(head)) return false;
  const things = all.some((w) => THING.has(w));
  // "Review Username" is somebody's name, and "Phone review" is a review.
  if (all.some((w) => SELF.has(w) || /^(?:kunden|nutzer|benutzer|klant|klanten).*(?:name|naam|mail|nummer|nr|id)$/.test(w))) return !things && (!all.some((w) => SAID.has(w)) || all.some((w) => /name|mail|^nom$|nombre|nome|naam|^author$|^phone$/.test(w)) && !SAID.has(all.at(-1)!));
  if (all.some((w) => WHEN.has(w))) return !all.some((w) => SAID.has(w)) || !SAID.has(all.at(-1)!);
  const rest = all.filter((w) => !GLUE.has(w) && !NUMBERED.has(w));
  return things ? /^(?:id|ids|nr|number|nummer)$/.test(all.at(-1)!) : all.at(-1) === "id" || !rest.length || rest.every((w) => WHOSE.has(w));
}
/** Whether a cell reads as the heading of a column, going by its words alone. */
function isHead(cell: string): boolean {
  if (cell.length > 200) return false;
  const all = wordsOf(cell);
  return saysWho(cell) || asks(cell) || (all.length > 0 && all.length < 7 && all.some((w) => SAID.has(w)) && all.every((w) => [SAID, GLUE, WHOSE, THING, WHEN, SELF, NUMBERED].some((x) => x.has(w))));
}
const named = (cell: string) => many(cell) > 1 && onlyName(cell, 5);
/** Whether nothing but people's names stand in a column. One word alone, such as "Super", can be an answer, so at least half have two. And answers come back, while names hardly do. */
const allNames = (cells: readonly string[]) => { const its = cells.filter((c) => c.trim()); return its.length > 1 && its.every((c) => onlyName(c, 5)) && its.filter(named).length * 2 >= its.length && new Set(its).size > its.length * 0.6; };
/** Whether the first row has the headings, although it has no word that is known for one: short cells, and under them something of another kind, such as figures or sentences. */
function headed(rows: readonly string[][]): boolean {
  const [first = [], ...rest] = rows, short = (c: string) => c.trim() !== "" && c.length <= 40 && many(c) <= 4 && !/[.!…]$|\d|@/.test(c);
  if (!rest.length || !first.every(short) || new Set(first).size < first.length) return false;
  if (first.some((c, i) => named(c) && rest.some((r) => named(r[i] ?? "")))) return false;
  return first.some((c, i) => {
    const under = rest.map((r) => r[i] ?? "").filter((x) => x.trim()), half = (is: (x: string) => boolean) => under.filter(is).length * 2 > under.length;
    return half((x) => /^[^\p{L}]*\d[^\p{L}]*$/u.test(x) || x.includes("@")) || (under.length > 1 && many(c) <= 3 && half((x) => many(x) >= 5));
  });
}
/** What of a table is read. `head` is null when it has no headings. `out` are the columns that are left out, as people know them. `sure`: it comes from a file of that kind. */
export function columnsOf(rows: readonly string[][], sure: boolean): { head: string[] | null; rows: string[][]; kept: number[]; out: string[] } {
  const first = rows[0] ?? [], told = first.filter((c) => isHead(c) && !asks(c)).length, short = first.every((c) => c.length <= 200 && (many(c) <= 6 || asks(c)));
  const head = (sure ? first.some(isHead) : short && (told > 0 || first.filter(asks).length > 1)) || (sure && first.length > 1 && headed(rows)) ? first : null, under = head ? rows.slice(1) : rows, out: string[] = [], kept: number[] = [];
  for (let i = 0; i < Math.max(first.length, 1); i++) {
    const cells = under.map((r) => r[i] ?? "").filter((c) => c.trim()), h = head?.[i] ?? "", all = wordsOf(h);
    // "User" can also be what the user wrote in a chat: then most of its cells are sentences.
    const speaks = all.length > 0 && all.every((w) => WHOSE.has(w)) && cells.filter((c) => many(c) >= 4).length * 2 > cells.length;
    if ((saysWho(h) && !speaks) || (first.length > 1 && !all.some((w) => SAID.has(w) || THING.has(w)) && allNames(cells))) out.push(h || "a column of names"); else kept.push(i);
  }
  return { head: head ? [...head] : null, rows: under.map((r) => [...r]), kept, out };
}
