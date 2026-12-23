// Takes personal details out of support text before it is sent, stored or read by Claude. Where it isn't sure, it takes out too much rather than too little.
// Pure and without imports: the browser and the server run the same code. Every pattern starts at the edge of a word or has a limit, so a long text costs little.

export type Removed = { emails: number; phones: number; cards: number; numbers: number; addresses: number; links: number; names: number };
/** What it can't do, said wherever its result is shown. */
export const SCRUB_NOTE = "Names inside a sentence aren’t found. Read the preview and remove any that are left.";

type Count = (what: keyof Removed) => string;
const MARKS: Record<keyof Removed, string> = { emails: "[email]", phones: "[phone]", cards: "[card]", numbers: "[number]", addresses: "[address]", links: "[link]", names: "[name]" };
const hasMark = (s: string) => /\[(?:email|phone|card|number|address|link|name)\]/.test(s);
const WORD = String.raw`[\p{L}\p{M}\p{N}]`, START = `(?<!${WORD})`, END = `(?!${WORD})`, digitsIn = (s: string) => s.match(/\p{Nd}/gu)?.length ?? 0;

/** Common words, which no name, speaker or order number is taken for. Lower case, without apostrophes. */
const COMMON = new Set((`a about above account actually add address after afternoon again agent all already also always am an and another any anybody anyone anything app apologies are around as asap ask at auto available away
back bad bank be because been before being bill booking both bot box bought broken but button by call came can cannot cant card case change chat check checkout christmas code colour color come company confirmed contact could couldnt customer customers
date day dear delivered delivery detail details did didnt different do does doesnt doing done dont each earlier either email error even evening ever every everybody everyone everything exchange explain
fault faulty few file first folks for friday from full fyi get getting give go going good got great had happened has hasnt have havent having he hello help her here hers hey hi him his hope how however
i id idea if ill im image important in info information instead into invoice is isnt issue it item items its ive just know last late later let like link list live location log login look looking lost
madam mail make manager many may maybe me message might mine missing model monday month more morning most much my name need needs never new next no nobody none not note nothing now number numbers of off ok okay old on once one only open options or order ordered orders other our out over
package parcel part password payment people phone photo please plus possible price problem product purchase question questions quick quite re really reason received recently ref reference refund refunds regarding reply request result resolved return returns right
saturday said same say screenshot second see seems seller send sent service she shipping shop should sir since size so solution some somebody someone something sorry soon staff status step steps still store subject such summary sunday support sure perfect system
team tel telephone thank thanks that thats the their them then there theres these they theyre thing things this those three thursday ticket time to today together tomorrow too total tracking tried try trying tuesday two type under until up update url urgent us use used user using
version very via want wanted warning was wasnt we website wednesday week well went were weve what whats when where wheres which while who whoever why will with within without wont working works would wouldnt writing wrong yes yesterday yet you your yours youre
pdf usa uk eu vat gmt utc usb
hallo ich wir mein meine meinen der die das ein eine es ist sie ihr ihre bitte danke und oder nicht kein keine wo wann wie warum was von mit für zusammen damen herren kunde kundin kundenservice bestellung frage problem betreff antwort
je mon ma mes nous notre le la les un une ce cette est vous votre merci et ou où quand comment pourquoi pas tous toutes client cliente commande objet réponse question
mi mis yo nosotros el los las una es su usted gracias y o dónde donde cuándo cuando cómo como por que qué no hola todos cliente equipo pedido pregunta asunto respuesta
io mio mia il lo gli è grazie e non dove quando perché ordine o meu minha não obrigado obrigada onde ik mijn het de een niet waar wanneer bedankt en jag min mitt det är inte tack var när
я мой моя мы это не где когда спасибо заказ и вы ваш pin cvv cvc otp dob passwort kennwort passcode contraseña clave senha wachtwoord pincode geburtsdatum birthday
wishes regards greetings sincerely grüße grüßen grüsse gruß gruss gruesse gruessen saludos saludo cordiales cordial saluti cordialement salutations amicalement groet groeten hälsningar hilsen doktor
我 我的 请问 订单 您好 你好 客服 お世話になっております 注文 고객 주문 안녕하세요`).split(/\s+/));
const bare = (w: string) => w.toLowerCase().replace(/['’.]/g, "");
/** The words of the company's name while one text is scrubbed, so they are never taken for a person's. Set and cleared by `scrubSupport`, which never waits. */
let company: { words: Set<string>; runs: string[] } = { words: new Set(), runs: [] };
const ours = (w: string) => company.words.size > 0 && (company.words.has(fold(w)) || company.words.has(fold(w.replace(/['’]s$/iu, ""))));
const common = (w: string) => COMMON.has(bare(w)), everyday = (w: string) => EVERYDAY.has(bare(w));
/** The same in a script without spaces. "田中" is half of "田中商店" and can be a customer too. */
const ownRun = (w: string) => company.runs.some((c) => w.includes(c) || (c.includes(w) && w.length * 2 > c.length));
/** Whether this is the company's name, or words of it, and nobody's: "Beanline", and not "Sarah Beanline". */
const onlyOurs = (name: string): boolean => {
  const words = company.words.size || company.runs.length ? name.match(NAME) ?? [] : [], own = (w: string) => ours(w) || ownRun(w);
  return words.some(own) && words.every((w) => own(w) || common(w) || AND.has(bare(w)));
};
/** Names that are also ordinary words, in English, German, French and Spanish. Known from a greeting, they go only where they can't be the word. */
const MONTHS = new Set("april may june august avril mai juin abril mayo junio".split(" "));
const EVERYDAY = new Set((`will mark grace rose faith hope joy bill pat frank rich art dawn autumn summer winter drew chase grant lance miles pierce reed sky ray gene guy earl duke dean baker cook young long short brown green white black gray grey king prince price
field stone wood park hill rivers banks bush bishop carter church power day love best strong sharp swift bright gold silver north west page book case ivy lily daisy iris violet ruby pearl amber crystal holly ginger sandy melody harmony charity patience destiny
major christian paris london sydney florence georgia virginia jordan chelsea kent austin houston lincoln chance angel star sunny rusty buddy rob sue nick josh skip trip kit max penny wade brook heath glen cliff forest lane mason hunter fisher archer
turner walker parker porter potter miller gardener singer weaver butler knight noble bell ball ford english french german
groß gross klein lang kurz weiß weiss schwarz braun könig kaiser vogel stein berg bach wolf fuchs sommer herbst sonntag freitag schnell neu jung alt engel stern richter meister koch schmied fischer jäger schneider weber bauer busch
petit grand blanc noir marin claire constant luz sol mar rosa paz cruz pilar consuelo dolores esperanza león`).split(/\s+/).concat([...MONTHS]));
/** What a line about a device or an answer starts with. No one is called that, so "Router:" isn't who speaks. */
const THINGS = new Set((`router modem bluetooth wifi wi-fi wlan tip tips hint answer answers warning caution device battery thermostat boiler printer screen browser settings menu power volume display keyboard camera filter lid pump cable charger adapter reset restart reboot
firmware software hardware windows android iphone ipad mac chrome safari firefox reminder example cause fix workaround background context discount voucher coupon tax subtotal reconnect kitchen top left right front expected result
produkt fehler gerät artikel grund wunsch ursache mangel lieferung versand rechnung zahlung bestellnummer kundennummer artikelnummer seriennummer modell zustand anliegen ort datum uhrzeit adresse anschrift gerätetyp hersteller
produit problème motif appareil référence quantité panne livraison raison producto motivo problema aparato referencia cantidad fecha entrega
drucker akku hinweis tipp antwort lösung achtung schritt astuce attention consejo solución paso nota ejemplo consiglio`).split(/\s+/));
const TITLES = new Set("mr mrs ms miss mx dr doktor prof professor sir madam herr herrn frau fräulein monsieur madame mademoiselle mme mlle m señor señora señorita sr sra srta senhor senhora signor signora signore dottore dott meneer mevrouw dhr mw pan pani sayın bay bayan господин госпожа dipl ing rev".split(" "));
const PARTICLES = new Set("van von der den de del della di da dos das du la le el al bin ibn abu ben ter ten y e zu zum zur af av st".split(" ")), AND = new Set(["and", "und", "et", "y", "e", "en", "och", "i", "и", "&"]);
const NAME_WORD = /([\p{L}\p{M}][\p{L}\p{M}'’-]{0,40})\.?|&/uy, SPACE = /[ \t\u00a0]{1,4}/y;
/** With a capital, or in a script that has none. */
const capital = (w: string) => /^\p{Lu}/u.test(w), uncased = (w: string) => /^\p{Lo}/u.test(w), unspaced = (w: string) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(w);

/** Where the name that starts at a place ends, or -1. `whole` wants nothing else before the next mark or the end of the line. */
function nameEnd(line: string, from: number, whole = false): number {
  const seen: { w: string; end: number }[] = [];
  for (let at = from; seen.length < 9; ) {
    NAME_WORD.lastIndex = at;
    const m = NAME_WORD.exec(line);
    if (!m) break;
    // A dot belongs to an initial or a title. Anywhere else it ends the sentence.
    const w = m[1] ?? m[0], dotted = m[0].endsWith(".") && (w.length === 1 || TITLES.has(bare(w)));
    seen.push({ w, end: at + w.length + (dotted ? 1 : 0) });
    SPACE.lastIndex = seen.at(-1)!.end;
    const gap = SPACE.exec(line);
    if (!gap) break;
    at = SPACE.lastIndex;
  }
  let first = 0;
  while (seen[first] && TITLES.has(bare(seen[first]!.w)) && seen[first + 1]) first++;
  // "Frau von der Leyen" and "mevrouw van der Berg".
  if (first > 0) { let on = first; while (seen[on] && !capital(seen[on]!.w) && PARTICLES.has(bare(seen[on]!.w))) on++; if (on > first && seen[on] && capital(seen[on]!.w) && !common(seen[on]!.w)) first = on; }
  const one = seen[first];
  // "Will Smith" is a name. "Will you" isn't.
  const starts = (i: number) => { const w = seen[i], next = seen[i + 1]; return Boolean(w && next && capital(w.w) && everyday(w.w) && capital(next.w) && !common(next.w)); };
  if (!one || (first === 0 && common(one.w) && !starts(0)) || (first > 0 && common(one.w) && !capital(one.w)) || (unspaced(one.w) && one.w.length > (/\p{Script=Katakana}/u.test(one.w) ? 12 : 5))) return -1;
  let last = first;
  if (capital(one.w)) {
    for (let i = first + 1; i < seen.length; i++) {
      const w = seen[i]!.w, joins = PARTICLES.has(bare(w)) || AND.has(bare(w)) || TITLES.has(bare(w));
      if (joins && !capital(w)) { const after = seen.slice(i + 1).find((x) => !PARTICLES.has(bare(x.w)) && !TITLES.has(bare(x.w))); if (!after || common(after.w) || !capital(after.w)) break; continue; }
      if (!capital(w) || common(w)) break;
      last = i;
    }
  } else if (seen.length - first <= 3 && !seen.slice(first).some((x) => common(x.w))) last = seen.length - 1;
  const end = seen[last]!.end;
  return whole && (last < seen.length - 1 || /^[ \t]*[\p{L}\p{N}[]/u.test(line.slice(end, end + 4))) ? -1 : end;
}
/** Whether a line is nothing but a name. */
const onlyName = (line: string, most: number): boolean => { const t = line.trim(); return t.length > 1 && t.length <= 60 && t.split(/\s+/).length <= most && (capital(t) || uncased(t)) && nameEnd(t, 0, true) >= t.replace(/[,.!]+$/, "").length; };

// Email addresses, also when they are cut by the end of a line or written out.
const LOCAL = String.raw`[\p{L}\p{M}\p{N}._%+'\u200b\u00ad-]`, LABEL = String.raw`[\p{L}\p{N}][\p{L}\p{M}\p{N}\u200b\u00ad-]{0,62}`, GAP = String.raw`[ \t]{0,3}(?:\r?\n[ \t>]{0,3})?`;
const TOP = "com|net|org|info|biz|io|co|app|dev|edu|gov|uk|de|fr|es|nl|pl|se|ch|eu|ca|au|br|pt|tr|ru|jp|kr|cn|dk|fi|ie|nz";
const DOT = String.raw`(?:[.．]|[ \t]?[(\[{][ \t]?(?:dot|\.)[ \t]?[)\]}][ \t]?|[ \t]dot[ \t]|\.\r?\n(?=(?:${TOP})(?!${WORD}))|\r?\n\.(?=\p{L}))`;
const BRACKETED = String.raw`[ \t]?[(\[{<][ \t]?(?:at|@)[ \t]?[)\]}>][ \t]?`;
const EMAILS = [
  new RegExp(String.raw`(?<!${LOCAL})${LOCAL}+(?:${GAP}[@＠]${GAP}|${BRACKETED}|%40)${LABEL}(?:\r?\n(?=[\p{L}\p{N}-]{1,63}\.\p{L}{2})${LABEL})?(?:${DOT}${LABEL}){1,8}`, "giu"),
  new RegExp(String.raw`(?<!${LOCAL})${LOCAL}+(?:[@＠]|${BRACKETED})${LABEL}`, "giu"),
];
const SPOKEN = new RegExp(String.raw`(?<!${LOCAL})(${LOCAL}+)[ \t]at[ \t](?!www\.)(?:${LABEL}(?:\.${LABEL}){0,3}\.(?:${TOP})(?![\p{L}\p{N}/]|\.\p{L})|${LABEL}(?:(?:[ \t]dot[ \t]|\.)${LABEL}){0,3}[ \t]dot[ \t]\p{L}{2,20}${END})`, "giu");
const HANDLE = new RegExp(String.raw`(?<!${WORD})[@＠][\p{L}\p{N}_](?:[\p{L}\p{N}_]|[.-](?=[\p{L}\p{N}_])){1,60}`, "gu");
function emails(text: string, gone: Count): string {
  let out = text;
  // "3@2.50" is a price.
  for (const re of EMAILS) out = out.replace(re, (m) => (/\p{L}/u.test(m) ? gone("emails") : m));
  return out.replace(SPOKEN, (m, local: string) => (common(local) ? m : gone("emails"))).replace(HANDLE, (m) => (onlyOurs(m.replace(/[_.-]+/g, " ")) ? m : gone("names")));
}

// Web addresses.
const LINK = String.raw`(?:(?:https?:\/\/|www\.)[^\s<>"]+|(?<![\p{L}\p{N}@.-])(?:[\p{L}\p{N}-]{1,63}\.){1,6}\p{L}{2,24}[/?#][^\s<>"]*)`, LINKS = new RegExp(LINK, "giu");
const AFTER = /[.,;:!?)\]}'”’»…#]+$/u;
const tells = (path: string) => /[\p{L}\p{N}]{12}/u.test(path) || path.split(/[/=&,]/).some((s) => s.length >= 6 && digitsIn(s) >= 4) || /%40/.test(path);
function links(text: string, gone: Count): string {
  return text.replace(LINKS, (all) => {
    const cut = all.search(/[?#]/), kept = cut < 0 ? all : all.slice(0, cut);
    if (hasMark(kept)) return gone("links");
    const end = /\[[a-z]+\]$/.test(all) ? "" : AFTER.exec(all)?.[0] ?? "", url = all.slice(0, all.length - end.length), at = url.search(/[?#]/), base = at < 0 ? url : url.slice(0, at), slash = base.replace(/^https?:\/\//i, "").indexOf("/");
    const path = slash < 0 ? "" : base.replace(/^https?:\/\//i, "").slice(slash);
    if (tells(path) || /^https?:\/\/[^/]*@/i.test(base)) return gone("links") + end;
    if (at < 0) return all;
    gone("links");
    return base + end;
  });
}

// Postal addresses. The sentence that holds one goes.
const UNIT = "hours?|hrs?|mins?|minutes?|seconds?|days?|weeks?|months?|years?|miles?|km|metres?|meters?|people|times|items?|pieces?|x|gb|tb|mb|usb|hard|flash|ssd|test|percent";
const UNITS = new RegExp(`${START}(?:${UNIT}|to|a|an|the|i|we|my|ago|in|for|and|or|is|was|of|on|by|with|from|via)${END}`, "iu"), NOT_UNIT = String.raw`(?![ \t]?(?:${UNIT})${END})`;
const NUMBERED = new RegExp(String.raw`(?<!${WORD})\p{Nd}{1,5}[a-z]?(?:[-/]\p{Nd}{1,5}[a-z]?)?,?[ \t]{1,3}((?:[\p{L}\p{M}.'’-]{1,30},?[ \t]{1,3}){0,4}?)(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|straße|strasse|rue|calle|avenida|ulica|straat|via(?=[ \t]\p{L}))(?!\p{L})`, "giu");
const CAPITALISED = /(?<![\p{L}\p{N}])\p{Nd}{1,5}[a-z]?,?[ \t]{1,3}(?:\p{Lu}[\p{L}\p{M}'’-]{0,30}[ \t]{1,3}){1,4}(?:Way|Close|Court|Square|Place|Terrace|Crescent|Gardens|Grove|Hill|Mews|Park|Highway|Parade|Walk|Row|Quay)(?!\p{L})/u;
const ABROAD = [
  new RegExp(String.raw`(?<!\p{L})\p{L}{2,40}(?<=straße|strasse|str|gasse|allee|platz|gatan|vägen|straat|laan|gracht|plein|weg)\.?[ \t]{1,2}\p{Nd}{1,4}[a-z]?${END}${NOT_UNIT}`, "iu"),
  new RegExp(String.raw`(?<!\p{L})(?:Via|Viale|Piazza|Corso|Vicolo|Plaza|Paseo|Avenida|Rua|Straße|Calle|calle|Rue|rue|Ul\.|ul\.|Al\.|al\.|Ulica|ulica|ул\.|улица|проспект|пр\.)[ \t]{1,2}(?:[\p{L}\p{M}.'’-]{1,30},?[ \t]{1,2}){1,4}\p{Nd}{1,4}[a-z]?${END}${NOT_UNIT}`, "u"),
  /(?<!\p{L})(?:p\.?[ \t]?o\.?[ \t]+box|postfach|apartado|casella postale|boîte postale)[ \t]{1,2}\p{Nd}+/iu,
  // Postal codes, most of them only beside a city.
  /(?<![\p{L}\p{N}])[a-z]{1,2}\d[a-z\d]?[ \t]?\d(?!mm|cm|kg|gb|mb|tb|ml|km|pm|am|ft|st|nd|rd|th)[a-z]{2}(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])[ABCEGHJ-NPRSTVXY]\d[A-Z][ \t]?\d[A-Z]\d(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}#])(?:[A-Z]{1,2}-)?\d{5}(?:-\d{4})?[ \t]{1,2}(?!(?:The|My|It|Is|We|Please|Thanks|And|But|When|Where|Has|Was)(?!\p{L}))\p{Lu}\p{L}{2}/u,
  /\p{Lu}[\p{L}\p{M}.]{1,30}(?:,[ \t]?|[ \t])(?:A[LKZR]|C[AOT]|D[EC]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])[ \t]\d{5}(?!\d)/u,
  /,[ \t]?(?:\p{Lu}[\p{L}\p{M}]{1,30}[ \t]){1,2}\d{5}(?!\d)/u, /(?<!\p{L})(?:NSW|VIC|QLD|SA|WA|TAS|ACT|NT)[ \t]\d{4}(?!\d)/u,
  /(?<![\p{L}\p{N}])(?:\d{4}[ \t]?[A-Z]{2}|\d{2}-\d{3}|\d{3}[ \t]\d{2})[ \t]\p{Lu}\p{Ll}{2}/u, /(?:^|,)[ \t]{0,2}(?!19|20)\d{4}[ \t]\p{Lu}\p{Ll}{2}/u,
  /〒|\d(?:丁目|番地|号|號)|[路街道][ \t]?\d/u,
];
const holdsAddress = (s: string) => /\p{Nd}|〒/u.test(s) && ([...s.matchAll(NUMBERED)].some((m) => !UNITS.test(m[1]!)) || CAPITALISED.test(s) || ABROAD.some((re) => re.test(s)));
/** "12 St. James Road" and "Lindenstr. 5" go on after the dot. */
/** Japanese and Chinese have no space between sentences. */
const SENTENCE = /(?<=[。！？])|(?<=[.!?;](?<!(?<!\p{L})(?:st|rd|ave|dr|mr|mrs|ms|nr|no|ul|al|ул|пр|av|apt|blvd|str)\.|str\.|(?<!\p{L})\p{L}\.)[ \t]+)(?=[\p{Lu}\p{Lo}\p{N}[])/giu;
const MARKER = /^(\s*===\s*)(.*?)(\s*===\s*)$/s, REPLY = /^\s*--- reply ---\s*$/i;
function addresses(lines: string[], gone: Count): string[] {
  return lines.map((line) => {
    if (!/\p{Nd}|〒/u.test(line)) return line;
    const ours = MARKER.exec(line), [before, inner, after] = ours ? [ours[1]!, ours[2]!, ours[3]!] : ["", line, ""];
    return before + inner.split(SENTENCE).map((s) => (holdsAddress(s) ? s.replace(/^(\s*)[\s\S]*?(\s*)$/, (_all, a: string, b: string) => a + gone("addresses") + b) : s)).join("") + after;
  });
}

// Numbers. Dates, prices, times, versions and sizes stay.
const EDGE = String.raw`(?<![\p{L}\p{N}+#@_]|[\p{L}\p{N}][-./:,])`, OPEN = String.raw`(?![-./:_]?[\p{L}\p{N}])`, SHUT = String.raw`(?![-./:,_]?[\p{L}\p{N}])`;
const DAY = "(?:0?[1-9]|[12]\\d|3[01])", MONTH = "(?:0?[1-9]|1[0-2])", CLOCK = String.raw`\d{1,2}:\d\d(?::\d\d(?:\.\d{1,6})?)?`, STAMP = String.raw`(?:(?:T|,?[ \t])${CLOCK}(?:Z|[+-]\d\d:?\d\d)?)?`;
const DATE = [..."-./"].flatMap((s) => [String.raw`(?:19|20)\d\d[${s}]${MONTH}[${s}]${DAY}`, String.raw`${DAY}[${s}]${MONTH}[${s}](?:19|20)\d\d`, String.raw`${MONTH}[${s}]${DAY}[${s}](?:19|20)\d\d`]).join("|");
const SHORT_DATE = [..."-./"].flatMap((s) => [String.raw`${DAY}[${s}]${MONTH}[${s}]\d\d`, String.raw`${MONTH}[${s}]${DAY}[${s}]\d\d`]).join("|");
const MONEY = "usd|eur|gbp|chf|sek|nok|dkk|pln|jpy|cad|aud|inr|kr|zł|yen|euros?|dollars?|pounds?|rs", AMOUNT = String.raw`(?:\d{1,3}(?:[,.'’ \u00a0\u202f]\d{3}){1,4}(?:[.,]\d{1,2})?|\d{1,9}(?:[.,]\d{1,2})?)`;
const VERSIONED = "v|ver\\.?|version|build|release|firmware|app|ios|ipados|macos|android|windows|chrome|firefox|safari|edge";
const KEEP = new RegExp(`(${[
  LINK, `${EDGE}(?:${DATE})${STAMP}${OPEN}`, String.raw`(?<!\d[ \t])${EDGE}(?:${SHORT_DATE})${STAMP}${OPEN}(?![ \t]\d)`, `${EDGE}${CLOCK}(?:[ \\t]?[-–][ \\t]?${CLOCK})?${SHUT}`,
  String.raw`${EDGE}(?:[01]?\d|2[0-4])\.[0-5]\d[ \t]?[-–][ \t]?(?:[01]?\d|2[0-4])\.[0-5]\d${SHUT}`, String.raw`${EDGE}(?:19|20)\d\d[ \t]?[-–/][ \t]?(?:(?:19|20)\d\d|\d\d)${SHUT}`,
  String.raw`\p{Sc}[ \t\u00a0]?${AMOUNT}(?!\p{N})`, `${START}(?:${MONEY})[ \\t]?${AMOUNT}${SHUT}`, String.raw`${EDGE}${AMOUNT}[ \t\u00a0]?(?:\p{Sc}|(?:${MONEY})${END})`, String.raw`${EDGE}(?:\d{1,3}(?:[,.]\d{3})+|\d{1,5})[.,]\d\d${SHUT}`, String.raw`${EDGE}\d{1,3}(?:,\d{3})+${SHUT}`,
  String.raw`${START}(?:${VERSIONED})[ \t]?\d{1,4}(?:\.\d{1,5}){1,4}${SHUT}`, String.raw`${EDGE}\d{1,2}(?:\.\d{1,2}){2}${SHUT}`, String.raw`(?<!\d[ \t])${EDGE}\d{3,4}[ \t]?[x×][ \t]?\d{3,4}${SHUT}`, String.raw`${START}\p{L}{3,12}[-/](?:19|20)\d\d${SHUT}`,
  String.raw`${EDGE}\d{1,6}(?:ml|mah|km|kg|mm|cm|mg|gb|mb|tb|kwh|wh|hz|mhz|ghz|rpm|px|lbs?|ft|g|w|v)${END}`,
].join("|")})`, "iu");
const IBAN = new RegExp(String.raw`${START}[a-z]{2}\d{2}(?:[ \t-]?[a-z0-9]{4}){2,7}(?:[ \t-]?\d{1,3})?${END}`, "giu"), SORT = /(?<!\p{L})(sort[ \t-]?code\W{0,3}(?:is[ \t])?)\d(?:[ \t-]?\d){5,7}(?!\p{N})/giu;
const JOIN = String.raw`(?:(?!\.[ \t])[ \t\u00a0\u2007\u2009\u200b\u202f\u2060.()/·‐-―-]){0,6}`;
const EXTENSION = String.raw`(?:[ \t]{0,2}(?:ext(?:ension)?|extn|x|poste|durchwahl|int|anexo)\.?[ \t]{0,2}:?\p{Nd}{1,6}${END})?`;
const PHONED = new RegExp(String.raw`${START}((?:phone|tel|telephone|mobile|mob|cell|fax|whatsapp|telefon|telefono|teléfono|téléphone|handy|móvil|portable|telefoon|(?:call|text|ring|reach)[ \t]me[ \t](?:on|at))(?:[ \t]{0,2}(?:numbers?|nummer|no\.|nr\.|is|:|\.)){0,3}[ \t]{0,2})(\+?\(?\p{Nd}(?:${JOIN}\p{Nd}){4,}${END}${EXTENSION})`, "giu");
const RUN = new RegExp(String.raw`(?:\+[ \t]?\(?|\(\+?|(?<!${WORD}|\p{L}[-_./]))\p{Nd}(?:${JOIN}\p{Nd}){5,}${END}${EXTENSION}`, "giu");
const TOKEN = new RegExp(String.raw`${START}[\p{L}\p{N}](?:[-_./]?[\p{L}\p{N}])*`, "gu");
const LABELS = "orders?|tickets?|case|invoice|account|acct|reference|ref|tracking|shipment|booking|bestellung|bestellnummer|auftrag|auftragsnummer|rechnung|rechnungsnummer|kundennummer|sendungsnummer|konto|kontonummer|commande|facture|pedido|factura|ordine|fattura|encomenda|fatura|bestelling|zamówienie";
const LABELLED = new RegExp(String.raw`(?:${START}(${LABELS})${END}|#)((?:[ \t]{0,2}(?:(?:numbers?|no|nr|num|nummer|numéro|número|numero|id|code|is|was|ist)${END}\.?|n[°º]|№|[#:=(-]|\r?\n(?=[^\n]*\d))){0,5})([ \t]{0,2})`, "giu");
const PIECE = /[\p{L}\p{N}](?:[-_./]?[\p{L}\p{N}])*/uy, MORE = /[ \t-]([\p{L}\p{N}](?:[-_./]?[\p{L}\p{N}])*)/uy;

/** The check digit of a payment card, for any 13 to 19 digits in the run. */
function isCard(digits: string): boolean {
  for (let from = 0; from + 13 <= digits.length && from < 30; from++) for (let n = 13; n <= 19 && from + n <= digits.length; n++) {
    let sum = 0;
    for (let i = 0; i < n; i++) { const d = Number(digits[from + n - 1 - i]) * (i % 2 ? 2 : 1); sum += d > 9 ? d - 9 : d; }
    if (sum % 10 === 0 && !/^(\d)\1*$/.test(digits.slice(from, from + n))) return true;
  }
  return false;
}
/** What stands after "order", "ticket", "#" and the like, when it reads as a number of theirs. */
function labelled(text: string, gone: Count): string {
  let out = "", at = 0;
  LABELLED.lastIndex = 0;
  for (let m = LABELLED.exec(text); m; m = LABELLED.exec(text)) {
    const from = m.index + m[0].length, label = m[1] ?? "", link = m[2]!;
    PIECE.lastIndex = from;
    const first = PIECE.exec(text)?.[0];
    if (!first || (label && !link && !m[3])) continue;
    let end = from + first.length, numbered = /\p{N}/u.test(first);
    for (let i = 0; i < 8; i++) {
      MORE.lastIndex = end;
      const next = MORE.exec(text);
      if (!next || !/\p{N}/u.test(next[1]!)) break;
      // "A 448 213" is one number. "order a 2 pack" isn't.
      if (!numbered && !/^\p{Lu}{1,4}$/u.test(first)) break;
      numbered = true; end += next[0].length;
    }
    const caps = /^[\p{Lu}-]{4,}$/u.test(first) && label !== label.toUpperCase(), mixed = /\p{Ll}\p{Lu}|\p{Lu}{2}\p{Ll}/u.test(first), said = !label || /[:=#°º№]|(?:^|\s)(?:n|id|code)/iu.test(link);
    if (!numbered && (common(first) || !(said || caps || mixed))) continue;
    out += text.slice(at, from) + gone(isCard(text.slice(from, end).replace(/\D/g, "")) ? "cards" : "numbers");
    at = end; LABELLED.lastIndex = end;
  }
  return out + text.slice(at);
}
function numbers(text: string, gone: Count): string {
  const whole = text.replace(IBAN, (m) => (digitsIn(m) >= 6 ? gone("numbers") : m)).replace(SORT, (_m, label: string) => label + gone("numbers"));
  return whole.split(KEEP).map((part, i) => (i % 2 || !part ? part ?? "" : labelled(part, gone).replace(PHONED, (_m, label: string) => label + gone("phones")).replace(RUN, (m) => {
    const digits = m.match(/\p{Nd}/gu)!;
    return digits.length >= 13 && isCard(digits.join("")) ? gone("cards") : digits.length < 7 || digits.length > 21 ? gone("numbers") : digits.length > 15 && !/x|t/i.test(m) ? gone("numbers") : gone("phones");
  }).replace(TOKEN, (m) => (m.length >= 6 && digitsIn(m) >= 4 ? gone("numbers") : m)))).join("");
}

// Names: after a greeting, in a signature, of who speaks in a chat log, and where the text says it is one.
const GREETING = new RegExp(String.raw`^([ \t>*"“]*(?:(?:hi|hello|hey|hiya|dear|good (?:morning|afternoon|evening|day)|hola|buenos días|buenas tardes|estimad[oa]|querid[oa]|bonjour|bonsoir|salut|cher|chère|hallo|guten (?:tag|morgen|abend)|moin|servus|liebe[rs]?|sehr geehrte[rs]?|ciao|buongiorno|buonasera|gentile|caro|cara|olá|bom dia|boa tarde|prezad[oa]|beste|geachte|goedemorgen|goedemiddag|hej|hejsan|cześć|dzień dobry|szanown[ya]|merhaba|sayın|привет|здравствуйте|добрый день|уважаем(?:ый|ая)|مرحبا|عزيزي|عزيزتي|नमस्ते|안녕하세요)(?!\p{L}|['’])|你好|您好|尊敬的|亲爱的|こんにちは)(?:[ \t]+(?:there|again|to)(?!\p{L}))?)([ \t]*[,،，、][ \t]*|[ \t]+|(?=[\p{Script=Han}\p{Script=Katakana}]))`, "iu");
const SIGN = String.raw`(?:(?:kind(?:est)?|best|warm(?:est)?|many|with)[ \t]+)?(?:regards|wishes|thanks)|best|thank(?:s| you)(?: (?:so much|very much|a lot|in advance|again))?|thx|cheers|sincerely|yours(?: (?:sincerely|faithfully|truly))?|love|take care|respectfully|mit (?:freundlichen|besten|vielen|lieben) grüßen|mit (?:freundlichen|besten|lieben) gruessen|(?:viele|liebe|beste|schöne|freundliche) grüße|mfg|vg|lg|danke|vielen dank|cordialement|bien cordialement|bien à vous|cdt|merci(?: d['’]avance)?|saludos(?: cordiales)?|un saludo|atentamente|gracias|(?:cordiali|distinti) saluti|grazie|atenciosamente|obrigad[oa]|cumprimentos|(?:met )?vriendelijke groet(?:en)?|groet(?:en|jes)?|bedankt|pozdrawiam|z poważaniem|dziękuję|med vänlig(?:a)? hälsning(?:ar)?|(?:vänliga )?hälsningar|mvh|tack|(?:med )?venlig hilsen|saygılarımla|teşekkürler|(?:with )?(?:best|kind|warm) (?:wishes|regards)|all the best|(?:viele|liebe|beste|schöne|freundliche|herzliche|mit herzlichen) (?:grüßen?|grüssen?|gruesse)|herzlichst|amicalement|bien amicalement|(?:sincères |cordiales |meilleures )?salutations|(?:un )?(?:cordial saludo|abrazo|saludo cordial)|(?:um )?abraços?|cordialmente|с уважением|спасибо|此致|谢谢|よろしくお願いします|감사합니다|شكرا`;
const SIGNS = new RegExp(String.raw`^[ \t>]*(?:(?:${SIGN})[ \t]*[,.!،，。]*|—|–|--|__+)[ \t]*$`, "iu"), SIGNED = new RegExp(String.raw`^([ \t>]*(?:(?:${SIGN})[ \t]*[,.!–—-]?[ \t]+|[—–~][ \t]*|--[ \t]+))(?=\p{L})`, "iu"), INLINE = new RegExp(String.raw`(?<=[.!?,)\]][ \t]{1,4})((?:${SIGN})[ \t]*[,.!–—-]?[ \t]+)(\p{Lu}[^.!?,:;[\]]{0,40}?)([.!]?[ \t]*)$`, "iu");
const TIME = String.raw`[(\[]?(?:\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4},?[ \t]{1,2})?\d{1,2}:\d\d(?::\d\d)?(?:[ \t]?[ap]\.?m\.?)?[)\]]?`, SPEAKER = new RegExp(String.raw`^([ \t>*]*(?:${TIME}[ \t]*[-–]?[ \t]*)?)(\p{L}[\p{L}\p{M}\p{N}_.'’-]{0,40}(?:[ \t][\p{L}\p{N}(][\p{L}\p{M}\p{N}_.'’)-]{0,40}){0,3})((?:[ \t]*,?[ \t]*${TIME})?[ \t]*[:：])(?=\s|$|\p{Lo})`, "iu");
const POSTED = new RegExp(String.raw`^([ \t]*)(\p{L}[\p{L}\p{M}'’. \t-]{0,60}?)([ \t]+${TIME}[ \t]*)$`, "iu");
const HEAD = /^([ \t>*]*(?:from|to|cc|bcc|attn|signed|recipient|customer|client|contact|agent|von|an|de|à|para|da|van|aan|name|full name|first name|last name|surname|customer name|your name|contact name|nachname|vorname|nom|prénom|nombre|apellidos?|cognome|nome|naam|姓名|名前|이름)[ \t]*[:：][ \t]*["“]?)(?=\p{L})/iu;
const CALLED = /(?<!\p{L})(?:my (?:full )?name is|my name['’]s|name is|ich hei(?:ß|ss)e|mein name ist|je m['’]appelle|mon nom est|me llamo|mi nombre es|mi chiamo|meu nome é|mijn naam is|ik heet|jag heter|nazywam się|меня зовут|我叫|私の名前は|제 이름은)[ \t]*/giu;
const BEFORE_MAIL = /((?:[\p{L}][\p{L}\p{M}'’.-]{0,40},?[ \t]{1,2}){1,5})(["”]?[ \t]*[<(]\[email\][>)])/giu, WROTE = /((?:[\p{L}][\p{L}\p{M}'’.-]{0,40}[ \t]{1,2}){1,5})(?=(?:wrote|schrieb|a écrit|escribió|ha scritto|schreef|skrev)[ \t]*:)/giu;
const ADDRESSED = /(?<![\p{Script=Han}々\]])[\p{Script=Han}々]{1,6}(?=様|さま|さん|殿)|(?<![\p{Script=Katakana}ー\]])[\p{Script=Katakana}ー・]{1,20}(?=様|さま|さん|殿)|(?<![\p{Script=Hangul}\]])\p{Script=Hangul}{2,4}(?=님|씨)|(?<=的|^|[^\p{Script=Han}\]])\p{Script=Han}{1,3}(?=先生|女士|小姐)/gmu;
const NO_ONE = new Set(["サポート", "カスタマー", "スタッフ", "店員", "担当者", "客", "皆", "皆様", "お客", "고객", "회원", "선생"]);
/** The words at the end of a run that can be a name: "Write to Sarah Khan " ends in two. */
function named(run: string, gone: Count): string {
  const words = [...run.matchAll(/[\p{L}\p{M}'’.-]+/gu)];
  let from = words.length;
  while (from > 0 && !common(words[from - 1]![0]) && (capital(words[from - 1]![0]) || uncased(words[from - 1]![0]) || (from < words.length && PARTICLES.has(bare(words[from - 1]![0]))))) from--;
  while (from < words.length && PARTICLES.has(words[from]![0])) from++;
  if (from === words.length) return run;
  if (onlyOurs(run.slice(words[from]!.index))) return run;
  return run.slice(0, words[from]!.index) + gone("names") + /[ \t]*$/.exec(run)![0];
}
/** Whether a label in front of a colon can be who speaks. "Problem:" and "Two things:" can't. */
const speaks = (label: string) => { const words = label.split(/[ \t]+/); return !words.some((w) => common(w.replace(/[()]/g, ""))) && (words.length === 1 || words.every((w) => !/^\p{Ll}/u.test(w) || PARTICLES.has(w))); };

/** People who say who they are. One word alone needs more than its capital, since "I'm British" and "this is Broken" have one too. */
const INTRO = /(?<!\p{L})(?:this is|i['’]m|i am|soy|habla|(?:le|te) (?:saluda|atiende|escribe)|ich bin|hier (?:ist|spricht|schreibt)|je suis|ici|sono|sou|ik ben)[ \t]{1,3}/giu, ONE_MORE = /^(?:,|[ \t]+(?:from|calling|again|here|speaking|writing|desde|aus)(?!\p{L}))/iu;
const HERE = /(^|[.!?,:])([ \t]{0,3})((?:\p{L}[\p{L}\p{M}'’-]{0,30}[ \t]){1,3})here(?=[ \t]{0,3}(?:[,.!:;]|$)|[ \t](?:again|from)(?!\p{L}))/giu;
/** "I'm Paul." says it with one word, and "This is Paul." doesn't: it reads like "This is Broken." */
const SELF = /^(?:i['’]m|i am|ich bin|je suis|soy|sono|sou|ik ben)[ \t]/iu, ENDS = /^[ \t]*(?:[.!]|$)|^[ \t](?:and|und|et|y|e|en)[ \t]/iu;
/** What people say they are, with a capital where none belongs, or in German. */
const STATES = /^(?:\p{L}{4,}(?:ing|ful|ous|ible|able|less)|\p{L}{2,}(?:nted|ated|ised|ized|oyed|used|ried|rned|ested|ocked|sted|ired|ased|lled|sfied)|angry|upset|happy|unhappy|sad|sick|ill|livid|glad|stuck|blind|vegan|diabetic|allergic|pregnant|rentner(?:in)?|student(?:in)?|lehrer(?:in)?|mutter|vater|mieter(?:in)?|käufer(?:in)?|verkäufer(?:in)?|(?:stamm|neu)kund(?:e|in)|anfänger(?:in)?|allergiker(?:in)?|deutscher?|österreicher(?:in)?|schweizer(?:in)?)$/iu;
/** "Thanks Sarah, your refund is on its way." */
const THANKED = /(^[ \t>*"“]*|[.!?…:][ \t]{1,3})((?:(?:many )?thanks|thank you|thx|sorry|apologies|danke|vielen dank|entschuldigung|entschuldige|merci|désolée?|pardon|gracias|perdón|perdona|lo siento|grazie|scusa|obrigad[oa]|desculpe|bedankt|tack|спасибо)(?: (?:again|so much|very much|a lot|nochmals|encore))?)[ \t]{1,3}(?=\p{Lu})/giu;
const NATIONS = new Set("british american german french spanish italian dutch polish swedish danish norwegian finnish irish scottish welsh english canadian australian indian chinese japanese korean russian turkish portuguese brazilian mexican european african asian muslim christian jewish catholic deaf".split(" "));
const TITLED = /(?<![\p{L}\p{N}])(?:[Mm]rs?|MRS?|[Mm]s|Miss|Mx|Dr|Prof|Herrn?|Frau|Fräulein|M(?=\.)|Mme|Mlle|[Mm]onsieur|[Mm]adame|Mademoiselle|[Ss]ra?|[Ss]rta|[Ss]eñor(?:a|ita)?|[Ss]ignor[ae]?|[Ss]enhora?|Dhr|[Mm]evrouw|[Mm]eneer)\.?[ \t]{1,3}(?=(?:(?:van|von|vom|der|den|de|del|du|la|zu|zur|ter|ten)[ \t]){0,3}\p{Lu})/gu;
/** "Jess Miller, Support": the name goes and the job stays. */
const WITH_JOB = /^([ \t>]*(?:[-–—~][ \t]*)?)([^,|–—[\]]{2,40}?)([ \t]*[,|–—][ \t]*)(\p{L}[\p{L}\p{M} &'’/-]{1,50})$/u, JOB = /support|service|care|team|manager|agent|client|customer|kunden|vertrieb|sales|success|desk|director|head of|lead|founder|ceo|assist|atención|soporte|klant|servizio|leiter|responsable|conseill/iu;
const COMPANY = /\S[ \t]+(?:ltd|limited|llc|inc|gmbh|ag|kg|ug|sarl|sas|sa|sl|bv|nv|plc|corp|company|oy|ab|srl|spa)\.?$/iu, OF_TEAM = /^['’]?s?[ \t]+(?:team|support|crew|staff|customers?|service)(?!\p{L})/iu;
const SIDE = /^(?:agent|customer|support|you|me|bot|client|user|system|operator|advisor|kunde|kundin|cliente)$/iu;

/** The names taken out so far, so the same word goes wherever else it stands. `pairs` are full names with an everyday word in them, and `runs` are in scripts without spaces. */
type Known = { words: Set<string>; everyday: Set<string>; pairs: Set<string>; runs: Set<string>; longest: number; /** Words that stand before "Support", "Ltd" or a product in the text. A greeting or a signature alone doesn't make them a person's name. */ firms: Set<string> };
const NAME = /[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*/gu, close = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** One spelling for "José", "JOSE" and "Jose". */
const fold = (w: string) => { const low = w.toLowerCase().replace(/’/g, "'"); return /[^\u0000-\u007f]/.test(low) && /\p{Script=Latin}/u.test(low) ? low.normalize("NFD").replace(/\p{M}/gu, "") : low; };
function learn(known: Known, name: string, lower = false, sure = false): void {
  let before: string | null = null;
  for (const [w] of name.matchAll(NAME)) {
    if (!sure && known.firms.has(fold(w))) { before = null; continue; }
    if (close.test(w)) { if (w.length >= 2 && !NO_ONE.has(w) && !common(w) && !ownRun(w)) { known.runs.add(w); known.longest = Math.max(known.longest, w.length); } continue; }
    if (TITLES.has(bare(w)) || PARTICLES.has(bare(w)) || !(lower || capital(w) || uncased(w))) { before = null; continue; }
    const f = fold(w), both = everyday(w);
    if (before !== null && !(ours(before) && ours(f))) known.pairs.add(`${before} ${f}`);
    before = f;
    for (const part of new Set([f, ...f.split("-")])) if (part.length >= 3 && !ours(part) && (part !== f || both || !common(w))) { if (EVERYDAY.has(part)) known.everyday.add(part); else if (!common(part)) known.words.add(part); }
  }
}
const EVERYWHERE = /(?<![\p{L}\p{M}\p{N}_@])\p{L}[\p{L}\p{M}]*(?:['’-](?!s(?!\p{L}))[\p{L}\p{M}]+)*(?![\p{L}\p{M}\p{N}_])/giu, LINKED = new RegExp(`(${LINK})`, "giu"), RUNS = /[\p{Script=Han}々]+|[\p{Script=Katakana}ー・]+|\p{Script=Hangul}+/gu, HELD = "\uE000";
/** The line without the names already known. A name that is an everyday word goes beside the rest of its name, after a comma at the end of a sentence, and in front of one at the start of a line. */
function without(line: string, known: Known, gone: Count): string {
  // A product word that was taken for a surname ("Hi Google Pay"): the word before it goes too, so no product is left cut in half.
  const WHOLE = "\uE001";
  const word = (m: string, at: number, all: string): string => {
    const cut = /^\p{L}{1,2}['’](?=\p{Lu})/u.exec(m)?.[0] ?? "", w = m.slice(cut.length), f = fold(w);
    if (!capital(w) && !uncased(w)) return m;
    if (known.words.has(f) || (f.includes("-") && f.split("-").some((x) => known.words.has(x)))) {
      const maker = GOODS.test(w) ? /([\p{L}\p{M}'’-]+)[ \t]$/u.exec(all.slice(Math.max(0, at - 42), at))?.[1] : undefined;
      // The company's own product stays whole.
      if (maker && ours(maker)) return m;
      return cut + (maker && known.firms.has(fold(maker)) ? WHOLE : HELD);
    }
    if (!known.everyday.has(f) && !ours(f)) return m;
    const end = at + m.length, before = all.slice(Math.max(0, at - 42), at), after = all.slice(end, end + 42), next = /^[ \t]([\p{L}\p{M}'’-]+)/u.exec(after)?.[1], last = /([\p{L}\p{M}'’-]+)[ \t]$/u.exec(before)?.[1];
    if ((next && known.pairs.has(`${f} ${fold(next)}`)) || (last && known.pairs.has(`${fold(last)} ${f}`))) return cut + HELD;
    // "Emma Clarke" goes at Emma, and "Emma" alone is the company.
    if (ours(f)) return m;
    if (/,[ \t]{1,3}$/.test(before) && /^[ \t]*(?:$|[.!?…])/.test(after)) return cut + HELD;
    return at < 42 && /^[ \t>]*$/.test(before) && /^,(?:\s|$)/.test(after) && !MONTHS.has(f) ? cut + HELD : m;
  };
  const run = (m: string): string => {
    if (/\p{Script=Katakana}/u.test(m)) return known.runs.has(m) ? HELD : m;
    let out = "", at = 0;
    while (at < m.length) {
      // The company's own name is never cut into.
      const own = company.runs.find((c) => m.startsWith(c, at));
      if (own) { out += own; at += own.length; continue; }
      let n = Math.min(known.longest, m.length - at);
      while (n > 1 && !known.runs.has(m.slice(at, at + n))) n--;
      if (n > 1) { out += HELD; at += n; } else out += m[at++];
    }
    return out;
  };
  const all = line.split(LINKED).map((part, i) => { if (i % 2 || !part) return part ?? ""; const l = known.words.size || known.everyday.size ? part.replace(EVERYWHERE, word) : part; return known.runs.size ? l.replace(RUNS, run) : l; }).join("").replace(/[\p{L}\p{M}'’-]+[ \t]\uE001/gu, HELD).replaceAll(WHOLE, HELD);
  // "Petra Schulz" goes whole when only "Petra" is known.
  return all === line ? line : all.replace(/\uE000(?:[ \t]\p{Lu}[\p{L}\p{M}'’-]{1,40}){1,2}/gu, (m) => { const words = m.slice(2).split(/[ \t]/), n = words.findIndex((w) => common(w) || ours(w) || THINGS.has(bare(w)) || EVERYDAY.has(bare(w)) || PRODUCT.test(w) || known.firms.has(fold(w))); return n < 0 ? HELD : `${HELD}${words.slice(n).map((w) => ` ${w}`).join("")}`; }).replace(/\uE000(?:[ \t]\uE000)*/g, () => gone("names"));
}

/** What stands after a company's name and not after a person's: "Beanline Support", "Beanline GmbH", "Google Pay", "Samsung TVs". */
const GOODS = /^(?:Pay|Maps?|Drive|Home|Watch|Store|Shop|App|Apps|TVs?|Cards?|Accounts?|Cloud|Music|Play|Pro|Plus|Premium|Phones?|Wallet|Prime|Express|Warranty|Website|Newsletter)$/u;
const PRODUCT = new RegExp(`${GOODS.source}|\\p{Lu}{2}|\\p{N}`, "u");
const STOP = String.raw`(?![\p{L}\p{N}])`, FIRMS = [
  new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}_])((?:\p{Lu}[\p{L}\p{M}'’-]{0,40}[ \t]){1,3})(?:Ltd|LTD|Limited|LLC|Inc|GmbH|AG|KG|UG|SARL|SAS|SA|SL|BV|NV|PLC|plc|Corp|Company|Oy|AB|SRL)${STOP}`, "gu"),
  new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}_])(\p{Lu}[\p{L}\p{M}'’-]{0,40}[ \t])(?:[Tt]eam|[Ss]upport|[Cc]rew|[Ss]taff|[Ss]ervice|[Cc]ustomer (?:[Cc]are|[Ss]ervice)|Kundenservice|Kundendienst|Pay|Maps|Drive|Home|Watch|Store|Shop|Apps?|TVs?|Cards?|Accounts?|Cloud|Music|Play|Pro|Plus|Premium|Phones?|Wallet|Prime|Express|Warranty|Website|Newsletter)${STOP}`, "gu"),
];
/** What a list of facts starts its lines with. Two people never do, so "Weight: 2 kg" over "Material: steel" isn't a chat. */
const FACTS = new Set((`light button weight height width length depth material brand city town county state country region street postcode zip plan quantity qty serial sku pattern style fabric finish capacity voltage plug pack contents ingredients allergens fit
farbe größe gewicht höhe breite länge marke stadt land straße menge taille couleur poids hauteur largeur marque ville pays color talla peso altura ancho marca ciudad país`).split(/\s+/));

function names(lines: string[], gone: Count, known: Known): string[] {
  const breaks = (l: string) => MARKER.test(l) || REPLY.test(l);
  for (const l of lines) for (const re of FIRMS) for (const m of l.matchAll(re)) for (const w of m[1]!.trim().split(/[ \t]/)) if (!common(w)) known.firms.add(fold(w.replace(/['’]s$/u, "")));
  // Which lines open a message, and whether the text is a chat: somebody speaks at a time, twice, or as "Agent:".
  const opens = new Set<number>(), labels = new Map<string, number>(), talk = new Set<number>();
  let chat = false, first = true, above: { i: number; who: string; sum: boolean } | null = null;
  lines.forEach((l, i) => {
    if (breaks(l)) { first = true; above = null; return; }
    if (first && l.trim()) { opens.add(i); first = false; }
    const s = HEAD.test(l) ? null : SPEAKER.exec(l), who = s ? s[2]! : /^[ \t>*]*(?:\[name\](?:[ \t]*\([^()]*\))?|agent|customer|client)[ \t]*:/i.test(l) ? "" : null;
    // Two different speakers on lines that follow each other are a chat.
    if (l.trim()) {
      const sum = /^[\s\p{Sc}]*\p{N}/u.test(l.slice(s?.[0].length ?? 0)), says = who === "" || (who !== null && capital(who) && speaks(who) && !who.toLowerCase().split(/[ \t]+/).some((w) => THINGS.has(w) || FACTS.has(w)));
      if (says && above && above.who !== who && !(sum && above.sum)) { talk.add(above.i); talk.add(i); }
      above = says ? { i, who: who!, sum } : null;
    }
    if (!s) return;
    if (/\d:\d\d/.test(s[1]! + s[3]!) || SIDE.test(s[2]!)) chat = true;
    labels.set(s[2]!, (labels.get(s[2]!) ?? 0) + 1);
  });
  // A list of facts has many different labels and none of them twice.
  if (labels.size > 3 && [...labels.values()].every((n) => n === 1)) talk.clear();
  const thing = (label: string) => label.toLowerCase().split(/[ \t]+/).some((w) => THINGS.has(w) || FACTS.has(w));
  /** Like `nameEnd`, and also a name that is an everyday word when nothing follows it: "Hi Will,". */
  const until = (l: string, at: number, whole = false): number => {
    const end = nameEnd(l, at, whole);
    if (end > 0) return end;
    const w = /^\p{Lu}[\p{L}\p{M}]{1,20}(?=[ \t]*(?:[,.!:;]|$))/u.exec(l.slice(at, at + 40))?.[0];
    return w && everyday(w) ? at + w.length : -1;
  };
  const isName = (t: string, most: number) => !SIGNS.test(t) && !COMPANY.test(t.trim()) && (onlyName(t, most) || (capital(t.trim()) && everyday(t.trim())));
  const out = lines.map((line, i) => {
    if ((line.length > 0 && !/\p{L}/u.test(line)) || MARKER.test(line)) return line;
    const run = (all: string) => { const left = named(all, () => ""); if (left !== all) learn(known, all.slice(left.trimEnd().length)); return named(all, gone); };
    let l = line.replace(BEFORE_MAIL, (_m, all: string, rest: string) => run(all) + rest).replace(WROTE, run).replace(ADDRESSED, (m) => { if (NO_ONE.has(m) || ownRun(m)) return m; learn(known, m, false, true); return gone("names"); });
    /** `sure` is what the text itself calls a name. Anywhere else the company's own name stays. */
    const put = (from: number, end: number, lower = false, sure = false) => { if (!sure && onlyOurs(l.slice(from, end))) return; if (!OF_TEAM.test(l.slice(end, end + 20))) learn(known, l.slice(from, end), lower, sure); l = l.slice(0, from) + gone("names") + l.slice(end); };
    if (SIGNS.test(l)) return l;
    const told: [number, number][] = [];
    const sure = new Set<number>();
    for (const m of l.matchAll(CALLED)) { const at = m.index + m[0].length, end = until(l, at); if (end > 0) { told.push([at, end]); sure.add(at); } }
    for (const m of l.matchAll(TITLED)) {
      // "meine Frau von der Arbeit" is no title.
      if (/^\p{Ll}/u.test(l.slice(m.index + m[0].length)) && /(?:^|[^\p{L}])(?:[MmDdSs]ein|[Ii]hr|[Uu]nser|[Ee]ure?|[Ee]in|[Dd]ie|[Dd]er)\p{Ll}{0,2}[ \t]$/u.test(l.slice(Math.max(0, m.index - 10), m.index))) continue;
      const end = nameEnd(l, m.index), one = /\p{Lu}[\p{L}\p{M}'’-]*/u.exec(l.slice(m.index + m[0].length, m.index + m[0].length + 60))![0];
      if (end > m.index + m[0].length && (!common(one) || everyday(one)) && !(m[0].startsWith("M.") && /(?<!\p{L})(?:size|größe|taille|talla|in|an?|[SLX])[ \t]$/iu.test(l.slice(Math.max(0, m.index - 8), m.index)))) { told.push([m.index, end]); sure.add(m.index); }
    }
    for (const m of l.matchAll(INTRO)) {
      const at = m.index + m[0].length, end = capital(l.slice(at, at + 2)) ? until(l, at) : -1, said = end > 0 ? l.slice(at, end) : "";
      if (said && !thing(said) && !NATIONS.has(bare(said.split(/[ \t]/)[0]!)) && (/[ \t]/.test(said) || (SELF.test(m[0]) && !STATES.test(said) && ENDS.test(l.slice(end, end + 6))) || ONE_MORE.test(l.slice(end, end + 14)))) { told.push([at, end]); if (SELF.test(m[0])) sure.add(at); }
    }
    for (const m of l.matchAll(THANKED)) {
      const at = m.index + m[0].length, end = capital(l.slice(at, at + 2)) ? until(l, at) : -1, said = end > 0 ? l.slice(at, end) : "";
      // "Thanks DHL, it came" thanks a company.
      if (said && !thing(said) && /^[ \t]*[,.!]/.test(l.slice(end, end + 4)) && !(/^\p{Lu}{2,}$/u.test(said) && !/^\p{Lu}{2}/u.test(m[2]!))) told.push([at, end]);
    }
    for (const m of l.matchAll(HERE)) {
      const at = m.index + m[1]!.length + m[2]!.length, said = m[3]!.trim();
      if (capital(said) && onlyName(said, 3) && !thing(said) && !said.split(/[ \t]+/).some(common) && (/[ \t]/.test(said) || /^(?:,|[ \t](?:from|again))/.test(l.slice(m.index + m[0].length, m.index + m[0].length + 6)))) told.push([at, at + said.length]);
    }
    // From the end to the front, and joined once: building the line anew for every name costs a long line its length squared. `kept` is where the finished pieces begin, `next` their first characters.
    const pieces: string[] = [];
    let edge = Infinity, kept = l.length, next = "";
    for (const [from, end] of told.sort((a, b) => b[1] - a[1] || a[0] - b[0])) {
      if (end > edge) continue;
      edge = from;
      const name = l.slice(from, end), own = sure.has(from);
      if (!own && onlyOurs(name)) continue;
      const rest = l.slice(end, kept), follows = (rest.slice(0, 20) + next).slice(0, 20);
      if (!OF_TEAM.test(follows)) learn(known, name, false, own);
      const mark = gone("names");
      pieces.push(rest, mark); next = (mark + follows).slice(0, 20); kept = from;
    }
    if (pieces.length) l = l.slice(0, kept) + pieces.reverse().join("");
    const head = HEAD.exec(l), speaker = head ? null : SPEAKER.exec(l);
    if (head) { const end = until(l, head[0].length, true); if (end > 0 && (!/^\p{Ll}/u.test(l.slice(head[0].length)) || !/customer|client|contact|agent/i.test(head[0]))) put(head[0].length, end); }
    // Where what somebody says starts, so a greeting in a chat is seen as well.
    let body = speaker ? speaker[0].length : /^[ \t]*agent[ \t]*:/i.test(l) ? l.indexOf(":") + 1 : 0;
    if (speaker) {
      // "Tom (Support)" keeps what he does.
      const label = speaker[2]!, who = label.replace(/[ \t]*\([^()]*\)$/, ""), timed = /\d:\d\d/.test(speaker[1]! + speaker[3]!), known = timed || ((chat || talk.has(i) || opens.has(i) || (labels.get(label) ?? 0) > 1) && !thing(who));
      if (who && known && speaks(who)) { const long = l.length; put(speaker[1]!.length, speaker[1]!.length + who.length, /[_.]/.test(who)); body += l.length - long; }
    }
    const posted = POSTED.exec(l);
    if (posted && onlyName(posted[2]!, 4)) put(posted[1]!.length, posted[1]!.length + posted[2]!.length);
    for (const at of body ? [0, body + (/^[ \t]*/.exec(l.slice(body))?.[0].length ?? 0)] : [0]) {
      const said = l.slice(at), greeting = GREETING.exec(said);
      if (greeting) {
        const from = at + greeting[0].length, comma = /^[ \t]*,/.test(greeting[2]!), end = until(l, from, comma);
        if (end > 0 && !(comma && !capital(l.slice(from)) && !uncased(l.slice(from)))) put(from, end, /^[ \t]*(?:[,.!]|$)/.test(l.slice(end, end + 5)));
      }
      const signed = SIGNED.exec(l.slice(at));
      if (signed) { const from = at + signed[0].length, end = until(l, from, true); if (end > 0 && l.slice(end).replace(/[.!,\s]/g, "") === "") put(from, end); }
    }
    const inline = INLINE.exec(l);
    if (inline && isName(inline[2]!, 4)) put(inline.index + inline[1]!.length, inline.index + inline[1]!.length + inline[2]!.length);
    // "Sarah," on the first line, and nothing else on it.
    const alone = opens.has(i) && !GREETING.test(l) ? /^([ \t>]*)([^,[\]]{2,60}),[ \t]*$/.exec(l) : null;
    if (alone && capital(alone[2]!) && isName(alone[2]!, 3)) put(alone[1]!.length, alone[1]!.length + alone[2]!.length);
    return l;
  });
  const swap = (i: number, whose: boolean) => { out[i] = out[i]!.replace(/^([ \t>]*(?:[-–—~][ \t]*)?)([\s\S]*?)(\s*)$/, (_m, a: string, name: string, b: string) => { if (onlyOurs(name)) return a + name + b; if (whose) learn(known, name); return a + gone("names") + b; }); };
  /** Takes the name out of "Jess Miller, Support". */
  const signs = (i: number, sure: boolean): boolean => {
    const m = WITH_JOB.exec(out[i]!.trimEnd());
    if (!m || onlyOurs(m[2]!) || !isName(m[2]!, 3) || m[4]!.split(/\s+/).length > 5 || !(sure || JOB.test(m[4]!))) return false;
    learn(known, m[2]!);
    out[i] = m[1]! + gone("names") + out[i]!.slice(m[1]!.length + m[2]!.length);
    return true;
  };
  // Up to two short lines after a sign-off: who signs, and their job.
  for (let i = 0; i < out.length; i++) {
    if (REPLY.test(out[i]!) || !SIGNS.test(out[i]!)) continue;
    let found = 0;
    for (let n = i + 1; n < out.length && n <= i + 6 && found < 2; n++) {
      const l = out[n]!, t = l.trim(), words = t.split(/\s+/);
      if (!t) continue;
      if (breaks(l) || SIGNS.test(l)) break;
      if (/^[>\s–—~-]*\[name\]/.test(l)) { found++; continue; }
      if (hasMark(l) || COMPANY.test(t)) continue;
      if (!found && signs(n, true)) { found++; continue; }
      if (onlyOurs(t)) continue;
      const short = t.length <= 40 && words.length <= 5 && !/[.?!:]$/.test(t.replace(/(?<!\p{L})\p{L}\.$/u, "")) && !/\p{N}/u.test(t) && /\p{L}/u.test(t), will = !found && isName(t, 1);
      if (!short || (!will && words.some((w) => common(w) && !(found && /^(?:of|and|for|at|in|customer|support|service|team|manager)$/i.test(w))))) break;
      swap(n, !found && isName(t, 4)); found++;
    }
  }
  // A name alone at the very end of a message, and one right above an address. One word needs the sentence before it to be over: "Update" can end a list.
  // Up to two lines under it can say the team or the company: "Tom" over "Beanline Support".
  const team = (l: string) => { const t = l.trim(), words = t.split(/\s+/); return capital(t) && t.length <= 40 && words.length <= 5 && !/[.?!:,;]$/.test(t.replace(/(?:Ltd|Inc|Co)\.$/, "")) && !/\p{N}/u.test(t) && !hasMark(t) && (COMPANY.test(t) || JOB.test(t) || onlyOurs(t)); };
  let below: string | null = null, end = true, foot = 0;
  for (let i = out.length - 1; i >= 0; i--) {
    const l = out[i]!;
    if (breaks(l)) { end = true; below = null; foot = 0; continue; }
    if (!l.trim()) { if (below !== null) below = ""; continue; }
    const t = l.replace(/^[ \t>]*(?:[-–—~][ \t]*)?/, ""), above = below !== null && /^[ \t>]*\[address\]/.test(below), last = end && out.slice(Math.max(0, i - 4), i).some((x) => x.trim() && !breaks(x));
    const over = /\s/.test(t.trim()) || /^\s*$|[.!?…。][ \t]*$/.test(out[i - 1] ?? "");
    if (!hasMark(l) && !SIGNS.test(l) && !COMPANY.test(t.trim())) {
      if ((above || (last && over)) && onlyName(t, above ? 4 : 3) && !t.split(/\s+/).some(common) && !onlyOurs(t)) swap(i, true);
      else if (last) signs(i, false);
    }
    end = end && foot < 2 && out[i] === l && team(l); if (end) foot++;
    below = l;
  }
  if (!known.words.size && !known.everyday.size && !known.runs.size) return out;
  return out.map((l) => { const ours = MARKER.exec(l); return REPLY.test(l) ? l : ours ? ours[1]! + without(ours[2]!, known, gone) + ours[3]! : without(l, known, gone); });
}

// Secrets with a label, and birth dates. The label stays, so the text still says what was there.
const SECRET = new RegExp(String.raw`${START}(?:pass(?:word|code|phrase)|pwd|pin(?:[ \t-]?(?:code|number))?|cvv2?|cvc|otp|(?:security|verification|one[ \t-]time|login|log-in|sms|access|authentication|2fa)[ \t-](?:code|password|passcode|pin)|passwort|kennwort|geheimzahl|prüfziffer|(?:sicherheits|einmal|bestätigungs|verifizierungs|zugangs)code|mot de passe|code (?:pin|secret|confidentiel|de sécurité|de vérification)|cryptogramme|contraseña|clave|código (?:pin|de seguridad|de verificación)|codice (?:pin|di sicurezza|di verifica)|senha|código de (?:segurança|verificação)|wachtwoord|pincode)${END}`, "giu");
const SAYS = String.raw`(?:is|was|ist|war|lautet|est|était|es|era|è|é)`, SET = new RegExp(String.raw`(?:[ \t]{1,2}(?:for|to|für|pour|para)[ \t]\S{1,40})?(?:([ \t]{0,2}(?:${SAYS})?[ \t]{0,2}[:=：][ \t]{0,3}(?:\r?\n)?)|([ \t]{1,2}${SAYS}[ \t]{1,2})|([ \t]{1,3}))["“'‘«]?`, "iuy");
const VALUE = /\p{Nd}(?:[ \t-]?\p{Nd}){2,}(?![\p{L}\p{N}])|\S+/uy;
function secrets(text: string, gone: Count): string {
  let out = "", at = 0;
  SECRET.lastIndex = 0;
  for (let m = SECRET.exec(text); m; m = SECRET.exec(text)) {
    SET.lastIndex = m.index + m[0].length;
    const set = SET.exec(text);
    if (!set) continue;
    const from = SET.lastIndex;
    VALUE.lastIndex = from;
    const value = (VALUE.exec(text)?.[0] ?? "").replace(/[.,;)"”’»]+$/, ""), end = from + value.length;
    if (!value || /^\[(?:email|phone|card|number|address|link|name)\]/.test(value)) continue;
    const digits = digitsIn(value), odd = digits > 0 || /\p{L}[!$%&*+=@#^~_]|[!$%&*+=@#^~_]\p{L}|\p{Ll}\p{Lu}/u.test(value), last = /^[.,;)"”’»]*[ \t]*(?:[\r\n]|$)/.test(text.slice(end, end + 6));
    const secret = set[1] !== undefined ? (/\n/.test(set[1]) ? odd : odd || last || !common(value)) : set[2] !== undefined ? odd : digits >= 3 || (digits > 0 && value.length >= 6);
    if (!secret) continue;
    out += text.slice(at, from) + gone("numbers");
    at = end; SECRET.lastIndex = end;
  }
  return out + text.slice(at);
}
const MONTH_NAME = String.raw`(?:jan|feb|fév|mar|mär|maer|apr|avr|abr|may|mai|maj|mei|jun|juin|jul|juil|aug|aoû|aou|ago|sep|set|okt|oct|out|ott|nov|dec|déc|dez|dic|ene|gen|mag|giu|lug|maa)\p{L}{0,8}\.?`, NTH = String.raw`\d{1,2}(?:st|nd|rd|th|er|º|\.)?`;
const BORN = new RegExp(String.raw`${START}(d\.?o\.?b\.?|date of birth|birth[ \t-]?date|birthday|born|geboren|geburtsdatum|geburtstag|geb\.|née?|né\(e\)|date de naissance|fecha de nacimiento|cumpleaños|nacid[oa]|nací|data di nascita|nat[oa]|data de nascimento|nascid[oa]|nasci|geboortedatum)((?:[ \t]{0,2}[:=]|[ \t]{1,2}(?:is|was|on|in|the|ist|am|im|den|est|le|en|es|el|il|em|op)${END}){0,3}[ \t]{0,3})(?:${NTH}[ \t]{1,2}(?:of |de )?${MONTH_NAME}(?:,?[ \t]{1,2}(?:de |del )?\d{2,4})?|${MONTH_NAME}[ \t]{1,2}${NTH}(?:,?[ \t]{1,2}\d{4})?|\d{1,4}[-./][ \t]?\d{1,2}[-./][ \t]?\d{1,4}|(?:19|20)\d\d)(?!\p{N})`, "giu");

const PASSES = 8;
function once(text: string, removed: Removed, known: Known): string {
  const gone: Count = (what) => { removed[what]++; return MARKS[what]; };
  // Line ends are kept as they were typed.
  const parts = links(emails(secrets(text, gone).replace(BORN, (_m, label: string, link: string) => label + link + gone("numbers")), gone), gone).split(/(\r\n|[\n\r\u2028\u2029])/), byLine = (all: string[], f: (lines: string[], gone: Count) => string[]) => { const done = f(all.filter((_, i) => i % 2 === 0), gone); return all.map((p, i) => (i % 2 ? p : done[i / 2]!)); };
  const counted = numbers(byLine(parts, addresses).join(""), gone).split(/(\r\n|[\n\r\u2028\u2029])/);
  return byLine(counted, (lines, count) => names(lines, count, known)).join("");
}
/**
 * The text without the personal details it can find, each replaced by what it was. Taking one out can uncover another, so it goes on until nothing changes:
 * what comes back always passes `scrubbed`. A name found in one place goes everywhere, and what was found in one round is remembered in the next.
 * `companyName` is what the form says the company is called. It stays where it stands alone. Where it is part of a person's name ("Emma Clarke" at Emma), it goes with the name, there and nowhere else.
 */
export function scrubSupport(text: string, companyName = ""): { text: string; removed: Removed } {
  const own = companyName.slice(0, 200).match(NAME) ?? [], before = company;
  company = { words: new Set(own.filter((w) => !close.test(w)).flatMap((w) => [fold(w), ...fold(w).split("-")])), runs: own.filter((w) => close.test(w)).sort((a, b) => b.length - a.length) };
  try { return scrub(text); } finally { company = before; }
}
function scrub(text: string): { text: string; removed: Removed } {
  const removed: Removed = { emails: 0, phones: 0, cards: 0, numbers: 0, addresses: 0, links: 0, names: 0 };
  const known: Known = { words: new Set(), everyday: new Set(), pairs: new Set(), runs: new Set(), longest: 0, firms: new Set() };
  let now = text;
  for (let i = 0; i < PASSES; i++) {
    const next = once(now, removed, known);
    if (next === now) return { text: now, removed };
    now = next;
  }
  // A text made to keep changing isn't a customer's.
  removed.numbers++;
  return { text: MARKS.numbers, removed };
}
/** Whether a text has nothing left that `scrubSupport` would take out. A server refuses any other. Give it the same company, or its name may count as left. */
export const scrubbed = (text: string, companyName = ""): boolean => scrubSupport(text, companyName).text === text;

const TITLES_OF: [keyof Removed, one: string, many: string][] = [["emails", "email address", "email addresses"], ["phones", "phone number", "phone numbers"], ["cards", "card number", "card numbers"], ["numbers", "other number", "other numbers"], ["addresses", "postal address", "postal addresses"], ["links", "link", "links"], ["names", "name", "names"]];
/** What was taken out, in a line. */
export function removedLine(r: Removed): string {
  const said = TITLES_OF.flatMap(([key, one, many]) => (r[key] ? [`${r[key].toLocaleString("en-US")} ${r[key] === 1 ? one : many}`] : []));
  return said.length ? `Removed: ${said.join(", ")}.` : "Nothing personal was found.";
}
