import { countryCode } from "../directory";
import { cleanCity, cleanState, stateCode } from "../clean/places";
import { fold } from "./text";
import type { PlaceSuggestion } from "./types";

// Places the import's rules left messy, once per distinct (city, state,
// country): a whole address or "City, Region, Country" in the city column, a
// metro area ("Greater Munich Area"), a postcode, a country in another
// language, no country where the state or a well-known city says it. Streets
// and postcodes are dropped, never kept. What these can't read goes to GLiNER
// (models.ts) and, for the last few, Qwen; every part a model returns must be
// in the text it was given.

/** Country names in German, French and Spanish the import's list lacks (folded). */
const MORE_COUNTRIES: Readonly<Record<string, string>> = {
  frankreich: "FR", francia: "FR", spanien: "ES", espagne: "ES", "vereinigte staaten": "US", "etats-unis": "US", "etats unis": "US",
  "estados unidos": "US", "eeuu": "US", "ee uu": "US", "royaume-uni": "GB", "royaume uni": "GB", "reino unido": "GB", "grossbritannien": "GB",
  "vereinigtes konigreich": "GB", italien: "IT", italie: "IT", niederlande: "NL", "pays-bas": "NL", "pays bas": "NL", "paises bajos": "NL",
  holanda: "NL", belgica: "BE", suiza: "CH", "osterreich": "AT", autriche: "AT", portugal: "PT", polen: "PL", pologne: "PL", polonia: "PL",
  schweden: "SE", suede: "SE", suecia: "SE", danemark: "DK", dinamarca: "DK", norwegen: "NO", norvege: "NO", noruega: "NO", finnland: "FI",
  finlande: "FI", irland: "IE", irlande: "IE", irlanda: "IE", mexiko: "MX", mexique: "MX", "mejico": "MX", brasilien: "BR", bresil: "BR",
  kanada: "CA", australien: "AU", australie: "AU", japon: "JP", japan: "JP", chine: "CN", "turquie": "TR", turquia: "TR", russland: "RU",
  russie: "RU", rusia: "RU", "inde": "IN", indien: "IN", "afrique du sud": "ZA", sudafrica: "ZA", "nouvelle-zelande": "NZ", "nueva zelanda": "NZ",
  griechenland: "GR", grece: "GR", grecia: "GR", tschechien: "CZ", "republique tcheque": "CZ", "republica checa": "CZ", ungarn: "HU",
  hongrie: "HU", hungria: "HU", rumanien: "RO", roumanie: "RO", rumania: "RO", luxemburgo: "LU", marokko: "MA", maroc: "MA", marruecos: "MA",
  morocco: "MA", tunisia: "TN", tunisie: "TN", algeria: "DZ", algerie: "DZ", senegal: "SN", "cote d'ivoire": "CI", "ivory coast": "CI",
};

/** Well-known cities and the country (and state) they are in, folded, in English and their own languages. */
const CITIES: Readonly<Record<string, [string, string, string | null]>> = Object.fromEntries(
  (
    [
      ["London", "GB", null, ["london", "londres", "londra"]], ["Manchester", "GB", null, ["manchester"]], ["Birmingham", "GB", null, []], ["Edinburgh", "GB", null, ["edimbourg", "edimburgo"]],
      ["Glasgow", "GB", null, []], ["Bristol", "GB", null, []], ["Leeds", "GB", null, []], ["Dublin", "IE", null, ["dublin"]], ["Cork", "IE", null, []],
      ["Paris", "FR", null, ["paris"]], ["Lyon", "FR", null, ["lyon"]], ["Marseille", "FR", null, ["marseille", "marsella"]], ["Toulouse", "FR", null, []], ["Nantes", "FR", null, []],
      ["Bordeaux", "FR", null, []], ["Lille", "FR", null, []], ["Strasbourg", "FR", null, []], ["Nice", "FR", null, []], ["Montpellier", "FR", null, []], ["Rennes", "FR", null, []],
      ["Berlin", "DE", null, []], ["Munich", "DE", null, ["munchen", "muenchen", "munich", "munique"]], ["Hamburg", "DE", null, ["hamburg", "hambourg", "hamburgo"]],
      ["Cologne", "DE", null, ["koln", "koeln", "cologne", "colonia"]], ["Frankfurt", "DE", null, ["frankfurt am main", "frankfurt", "francfort", "francfort-sur-le-main"]],
      ["Stuttgart", "DE", null, []], ["Düsseldorf", "DE", null, ["dusseldorf", "duesseldorf"]], ["Leipzig", "DE", null, []], ["Dresden", "DE", null, ["dresde"]],
      ["Hanover", "DE", null, ["hannover", "hanovre"]], ["Nuremberg", "DE", null, ["nurnberg", "nuernberg", "nuremberg"]], ["Bremen", "DE", null, []], ["Essen", "DE", null, []],
      ["Dortmund", "DE", null, []], ["Bonn", "DE", null, []], ["Mannheim", "DE", null, []], ["Karlsruhe", "DE", null, []],
      ["Vienna", "AT", null, ["wien", "vienne", "viena"]], ["Graz", "AT", null, []], ["Linz", "AT", null, []], ["Salzburg", "AT", null, ["salzbourg", "salzburgo"]],
      ["Zurich", "CH", null, ["zurich", "zuerich", "zurigo"]], ["Geneva", "CH", null, ["geneve", "genf", "ginebra", "ginevra"]], ["Basel", "CH", null, ["bale", "basilea"]],
      ["Bern", "CH", null, ["berne", "berna"]], ["Lausanne", "CH", null, []],
      ["Madrid", "ES", null, []], ["Barcelona", "ES", null, ["barcelone"]], ["Valencia", "ES", null, ["valence"]], ["Seville", "ES", null, ["sevilla", "seville"]],
      ["Bilbao", "ES", null, []], ["Málaga", "ES", null, ["malaga"]], ["Zaragoza", "ES", null, ["saragosse"]], ["A Coruña", "ES", null, ["a coruna", "la coruna"]],
      ["Lisbon", "PT", null, ["lisboa", "lisbonne", "lissabon"]], ["Porto", "PT", null, ["oporto"]], ["Rome", "IT", null, ["roma", "rom"]], ["Milan", "IT", null, ["milano", "mailand", "milan"]],
      ["Turin", "IT", null, ["torino"]], ["Naples", "IT", null, ["napoli", "neapel", "napoles"]], ["Florence", "IT", null, ["firenze", "florenz", "florencia"]],
      ["Amsterdam", "NL", null, []], ["Rotterdam", "NL", null, []], ["The Hague", "NL", null, ["den haag", "la haye", "la haya", "s-gravenhage"]], ["Utrecht", "NL", null, []], ["Eindhoven", "NL", null, []],
      ["Brussels", "BE", null, ["bruxelles", "brussel", "bruselas", "brussel"]], ["Antwerp", "BE", null, ["antwerpen", "anvers", "amberes"]], ["Ghent", "BE", null, ["gent", "gand"]],
      ["Luxembourg", "LU", null, []], ["Copenhagen", "DK", null, ["kobenhavn", "copenhague", "kopenhagen"]], ["Stockholm", "SE", null, ["estocolmo"]], ["Gothenburg", "SE", null, ["goteborg"]],
      ["Oslo", "NO", null, []], ["Helsinki", "FI", null, []], ["Warsaw", "PL", null, ["warszawa", "varsovie", "varsovia", "warschau"]], ["Kraków", "PL", null, ["krakow", "cracovie", "cracovia"]],
      ["Prague", "CZ", null, ["praha", "prag", "praga"]], ["Budapest", "HU", null, []], ["Bucharest", "RO", null, ["bucuresti", "bucarest", "bukarest"]], ["Athens", "GR", null, ["athina", "athenes", "atenas", "athen"]],
      ["New York", "US", "NY", ["new york", "nueva york", "new york city", "manhattan", "brooklyn"]], ["Los Angeles", "US", "CA", ["los angeles"]], ["Chicago", "US", "IL", []],
      ["Houston", "US", "TX", []], ["Phoenix", "US", "AZ", []], ["Philadelphia", "US", "PA", []], ["San Antonio", "US", "TX", []], ["San Diego", "US", "CA", []],
      ["Dallas", "US", "TX", []], ["Austin", "US", "TX", []], ["San Jose", "US", "CA", []], ["San Francisco", "US", "CA", ["san francisco", "san fran"]],
      ["Seattle", "US", "WA", []], ["Denver", "US", "CO", []], ["Boston", "US", "MA", []], ["Atlanta", "US", "GA", []], ["Miami", "US", "FL", []], ["Washington", "US", "DC", ["washington dc", "washington d c"]],
      ["Detroit", "US", "MI", []], ["Minneapolis", "US", "MN", []], ["Nashville", "US", "TN", []], ["Portland", "US", "OR", []], ["Las Vegas", "US", "NV", []], ["Charlotte", "US", "NC", []],
      ["Toronto", "CA", "ON", []], ["Montréal", "CA", "QC", ["montreal"]], ["Vancouver", "CA", "BC", []], ["Calgary", "CA", "AB", []], ["Ottawa", "CA", "ON", []],
      ["Sydney", "AU", "NSW", []], ["Melbourne", "AU", "VIC", []], ["Brisbane", "AU", "QLD", []], ["Perth", "AU", "WA", []], ["Auckland", "NZ", null, []],
      ["Mexico City", "MX", null, ["ciudad de mexico", "mexico city", "cdmx", "mexico df"]], ["São Paulo", "BR", null, ["sao paulo"]], ["Rio de Janeiro", "BR", null, ["rio de janeiro"]],
      ["Buenos Aires", "AR", null, []], ["Bogotá", "CO", null, ["bogota"]], ["Santiago", "CL", null, ["santiago de chile"]], ["Lima", "PE", null, []],
      ["Singapore", "SG", null, ["singapour", "singapur"]], ["Hong Kong", "HK", null, []], ["Tokyo", "JP", null, ["tokio"]], ["Dubai", "AE", null, ["dubai"]], ["Tel Aviv", "IL", null, ["tel aviv", "tel aviv-yafo"]],
      ["Bangalore", "IN", null, ["bengaluru", "bangalore"]], ["Mumbai", "IN", null, ["bombay"]], ["Cape Town", "ZA", null, ["kapstadt", "le cap", "ciudad del cabo"]], ["Johannesburg", "ZA", null, []],
      ["Istanbul", "TR", null, []],
    ] as [string, string, string | null, string[]][]
  ).flatMap(([name, country, state, alt]) => [fold(name), ...alt].map((k) => [k, [name, country, state] as [string, string, string | null]])),
);

/** Words that wrap a metro area ("Greater Boston Area", "Région de Lyon", "Großraum München"). */
const AREA_WRAP = /^(?:greater|grand|grande|metro|metropolitan|region|region de|région de|großraum|grossraum|metropolregion|area de|área de|area metropolitana de|área metropolitana de|zona de|agglomeration de)\s+|\s+(?:bay area|metropolitan area|metro area|metroplex|area|region|metropolitan|metro|and surroundings|und umgebung|et environs|y alrededores|umgebung)$/i;
/** Not a place at all. */
const NO_PLACE = /^(?:remote|anywhere|worldwide|global|home ?office|telecommute|telework|teletravail|télétravail|remoto|teletrabajo|n\/?a|none|unknown|tbd|tba|-+|\?+|various|multiple|several|everywhere|online|virtual)$/i;
/** Street words: whole words, or the end of a German compound ("Hauptstraße"). */
const STREET_WORD = /(?:\b(?:street|st\.|road|rd\.?|avenue|ave\.?|boulevard|blvd|lane|drive|suite|ste\.?|floor|po box|p\.o\. box|apt|unit|rue|bd|chemin|impasse|calle|avenida|avda|plaza|paseo|carrer|via|piso)\b|(?:strasse|straße|str\.|gasse|allee|platz|weg|ring|damm)\b)/iu;
/** A street or a postbox: a number with a street word, or a house number before words ("12 High Street", "Rue de Rivoli 10"). */
const STREET = { test: (s: string) => (/\d/.test(s) && STREET_WORD.test(s)) || /^\d{1,4}[a-z]?\s+\p{L}/iu.test(s) };
/** A postcode before the city ("80331 München", "1000 Bruxelles"). */
const POSTCODE_CITY = /^\d{4,5}\s+(\p{L}.*)$/u;
/** A postcode on its own (US, DE, FR, ES, UK, CA, NL...). */
const POSTCODE = /^(?:[a-z]{1,2}-?)?\d{4,5}(?:-\d{4})?$|^[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2}$|^[a-z]\d[a-z]\s*\d[a-z]\d$|^\d{4}\s?[a-z]{2}$/i;

function countryOf(part: string): string | null {
  const f = fold(part).replace(/[.]/g, "").trim();
  if (!f) return null;
  if (MORE_COUNTRIES[f]) return MORE_COUNTRIES[f]!;
  // Two or three letters only when written in capitals ("DE", "USA"): "de" and "la" are words.
  if (f.length <= 3 && part.trim() !== part.trim().toUpperCase()) return null;
  const c = countryCode(part);
  return c && c !== "EU" ? c : null;
}

function cityOf(part: string): { city: string; country: string | null; state: string | null } {
  const unwrapped = part.replace(AREA_WRAP, "").replace(AREA_WRAP, "").trim() || part;
  const known = CITIES[fold(unwrapped)];
  if (known) return { city: known[0], country: known[1], state: known[2] };
  const cleaned = cleanCity(unwrapped).city ?? unwrapped;
  const alias = CITIES[fold(cleaned)];
  if (alias) return { city: alias[0], country: alias[1], state: alias[2] };
  return { city: cleaned, country: null, state: null };
}

export type PlaceRuling = { suggestion: PlaceSuggestion; confidence: number; reason: string; complete: boolean };

/**
 * The rules' reading of a messy place, or null when they change nothing. Parts
 * are taken from all three columns, split at commas; postcodes and streets are
 * dropped; each part is a country, a state or province, or a city.
 */
export function placeByRules(city: string | null, state: string | null, country: string | null): PlaceRuling | null {
  const parts: { text: string; from: "city" | "state" | "country" }[] = [];
  const reasons: string[] = [];
  for (const [text, from] of [[city, "city"], [state, "state"], [country, "country"]] as const) {
    if (!text) continue;
    for (const raw of text.split(/\s*[,;|]\s*|\s+[-–]\s+/)) {
      const p = raw.trim();
      if (!p) continue;
      // "Sydney NSW 2000", "Seattle WA": a state code at the end of a city part.
      const m = from === "city" ? /^(\p{L}[\p{L}' .-]*?)\s+([A-Z]{2,3})(?:\s+\d{4,5}(?:-\d{4})?)?$/u.exec(p) : null;
      if (m && stateCode(m[2]!)) parts.push({ text: m[1]!, from }, { text: m[2]!, from });
      else parts.push({ text: p, from });
    }
  }
  if (!parts.length) return null;
  let given: string | null = null;
  let stateCountry: string | null = null;
  let cityCountry: string | null = null;
  let outState: string | null = null;
  let outCity: string | null = null;
  let freeState = false;
  let fromCity = false;
  const unknown: string[] = [];
  let dropped = 0;
  for (const p of parts) {
    if (NO_PLACE.test(p.text)) {
      dropped++;
      reasons.push(`"${p.text}" isn't a place`);
      continue;
    }
    const pc = POSTCODE_CITY.exec(p.text);
    if (!pc && (STREET.test(p.text) || POSTCODE.test(p.text))) {
      dropped++;
      continue;
    }
    // "Paris 75008", "10115 Berlin", "IL 62704", "Dublin 2": the postcode or district number dropped.
    const text = (pc ? pc[1]! : p.text).replace(/\b\d{4,5}(?:-\d{4})?\b/g, "").replace(/\s+\d{1,2}$/, "").replace(/\s+/g, " ").trim();
    if (text !== p.text) dropped++;
    if (!text) continue;
    const short = /^[A-Za-z]{2,3}$/.test(text);
    const asCountry = countryOf(text);
    const asState = stateCode(text);
    let kind: "country" | "state" | "city" | null;
    if (p.from === "country") kind = asCountry ? "country" : asState ? "state" : null;
    else if (p.from === "state") kind = asState ? "state" : asCountry ? "country" : null;
    // A code alone in the city column is a country when it can't be a state ("Remote - US").
    else if (!outCity) kind = asCountry && (!short || !asState) && !knownCity(text) ? "country" : asState && !short && !knownCity(text) ? "state" : "city";
    // After the city a two-letter code is a state ("Springfield, IL") unless the city is known to be in that country ("Berlin, DE").
    else if (asState && short) kind = cityCountry && asCountry === cityCountry ? "country" : "state";
    else kind = asCountry ? "country" : asState ? "state" : null;
    if (kind === "country" && !given) given = asCountry;
    else if (kind === "state" && (!outState || fromCity)) {
      // A state written in the text wins over a well-known city's own.
      outState = asState!.code;
      stateCountry = asState!.country;
      fromCity = false;
    } else if (kind === "city" && !outCity) {
      const ci = cityOf(text);
      outCity = ci.city;
      if (ci.city !== text) reasons.push(`city "${ci.city}"`);
      cityCountry = ci.country;
      if (ci.state && !outState) {
        outState = ci.state;
        stateCountry = ci.country;
        fromCity = true;
      }
    } else if (!kind && outCity && !outState && p.from !== "country") {
      // A region the state list doesn't know ("Munich, Bavaria, Germany"), kept as written.
      outState = cleanState(text).state;
      freeState = true;
    } else unknown.push(text);
  }
  // The country: as written, else from the state, else from a well-known city.
  const outCountry = given ?? stateCountry ?? cityCountry;
  const inferred = given ? null : stateCountry ? "state" : cityCountry ? "city" : null;
  // A well-known city's own state only when the country agrees ("Paris, TX" is Texas's Paris).
  if (outState && cityCountry && stateCountry && cityCountry !== stateCountry && outCity && knownCity(outCity)?.[2] === outState) outState = null;
  if (freeState && !outCountry) unknown.push(outState ?? "");
  const suggestion: PlaceSuggestion = { city: outCity, state: outState, country: outCountry };
  const same = suggestion.city === city && suggestion.state === state && suggestion.country === country;
  if (same) return null;
  if (dropped) reasons.push("postcode or street dropped");
  if (inferred === "state") reasons.push("country from the state");
  if (inferred === "city") reasons.push("country from a well-known city");
  if (unknown.length) reasons.push(`didn't place "${unknown.join(", ")}"`);
  if (!reasons.length) reasons.push("split into city, state and country");
  const confidence = unknown.length ? 0.7 : inferred === "city" ? 0.85 : !outCity && !outState && !outCountry ? 0.9 : 0.95;
  return { suggestion, confidence, reason: reasons.join(", "), complete: !unknown.length && (outCountry !== null || (!outCity && !outState)) };
}

/** True when a place's text holds a street or house number: such values stay on this Mac, out of the shared cache. */
export const hasStreet = (s: string | null | undefined) => !!s && s.split(/\s*[,;|]\s*/).some((p) => STREET.test(p) && !POSTCODE_CITY.test(p));

/** Folded city names the rules know (for checking a model's answer). */
export const knownCity = (s: string) => CITIES[fold(s)] ?? null;
export { countryOf as placeCountry };
