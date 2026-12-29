// What a CV gives away about its person that most employers don't need: birth, age, family, origin, gender, faith and health. In English and in the languages where a CV often has them.
// It names a kind of detail and never repeats it. What it finds has to be right, so a word that could mean something else counts only beside a detail that is sure.

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
/** Where a detail begins: at the start of a line, or after a mark that parts one from the next. */
const START = "(?:^|[|•·;,\\t/(]|\\s[–—-]\\s|\\.\\s)[^\\p{L}\\p{N}]*", END = "(?![\\p{L}\\p{N}])", LABEL = "[ \\t]?[:–-]";
const NUM = "(?:\\d|one|two|three|four|five|ein|eine|einen|zwei|drei|vier|fünf|un|une|deux|trois|quatre|cinq|uno|una|dos|tres|cuatro|cinco|due|tre|quattro|cinque|een|twee|drie|vijf|um|uma|dois|duas|três|quatro)", KIDS = "(?:children|child|kids?|kinder|kind|enfants?|hij[oa]s?|figli[oa]?|kinderen|filh[oa]s?)";
const at = (...all: string[]) => new RegExp(`${START}(?:${all.join("|")})${END}`, "iu"), any = (...all: string[]) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${all.join("|")})`, "iu"), whole = (...all: string[]) => new RegExp(`^(?:${all.join("|")})$`, "iu");
/** A mark at school beside the name of a subject, such as "Religion: 2" and "Religion: sehr gut", or the course it was. */
const NO_MARK = "(?!\\s*(?:[a-f][+-]?|\\d+[.,]?\\d*|(?:sehr )?gut|befriedigend|ausreichend|mangelhaft|teilgenommen|[lg]k|leistungskurs|grundkurs|abitur\\p{L}*|lehramt|(?:very )?good|excellent|merit|distinction|pass|a[- ]levels?|as[- ]level|gcse|(?:très |assez )?bien|passable|sobresaliente|notable|aprobado|ottimo|distinto|buono|sufficiente|(?:zeer )?goed|voldoende|(?:muito )?bom)(?:[^\\p{L}]|$))";
/** Where somebody speaks of the person of the CV: at the start of a line or a part of it, or right behind the name it begins with. "Taught pupils (aged 16)" and "Coach of a team, age 12" are of others. */
const OF_THEM = (words: string) => new RegExp(`(?:^|[|•·\\t]|\\.\\s)[^\\p{L}\\p{N}]*(?:${words})`, "iu"), NAMED = /^\s*(?:\p{Lu}[\p{L}'’.-]*[ \t]+){1,3}\p{Lu}[\p{L}'’-]*[ \t]*[,(–—-]?[ \t]*(?=\p{Ll}|\d)/u;
const BORN = `born:? (?:(?:on|in) )?(?:the )?(?:\\d{1,2}[./ -]|\\d{1,2}(?:st|nd|rd|th) |${MONTH}|(?:19[3-9]|20[01])\\d)`, AGED = "(?:(?:aged?|alter|âge|edad|età|leeftijd|idade)(?:[ \\t]?[:–-][ \\t]?\\d{2}(?!\\d| ?(?:to|bis|à|a|–|-|\\+|und|and))|[ \\t]\\d{2}(?=[ \\t]*(?:$|[|•·,;.)]|years|jahre|ans|años|anni|jaar|anos)))|\\d{2} years? old(?!\\p{L}))";

/** Said wherever they stand in a line. */
const SURE: Record<string, RegExp[]> = {
  "a date of birth": [any(`date of birth${END}`, "d\\.?o\\.?b\\.?(?= ?[:.\\d])", `birth ?date${END}`, "birthday(?= ?:)", `i was born (?:on |in )?(?:the )?(?:\\d|${MONTH})`), OF_THEM(BORN),
    any("geburts(?:datum|tag)", "geboren (?:am )?\\d", "geboren:? ?(?:am )?\\d", "geb\\. ?(?:am )?\\d", "date de naissance", "née?(?:\\(e\\))? (?:le|en) \\d", "fecha de nacimiento", "nacid[oa] (?:el |en )?\\d", "data di nascita", "nat[oa](?: a [\\p{L} ]{2,30}?)?,? (?:il |nel )\\d", "geboortedatum", "geboren op \\d", "data de nasc", "nascid[oa] (?:a |em |no dia )\\d"), /(?:^|\s)\* ?\d{1,2}\.\s?\d{1,2}\.\s?(?:19|20)\d\d/],
  "an age": [OF_THEM(AGED), /(?<![\p{L}\p{N}])(?:i am|i['’]m) \d{2}(?= years old|[,.]|\s*$)/iu],
  "a marital status": [any(`(?:marital|civil|family) status${END}`, `familienstand${END}`, `zivilstand${END}`, `personenstand${END}`, `situation (?:de famille|familiale|matrimoniale)${END}`, `état civil${END}`, `estado civil${END}`, `stato civile${END}`, `burgerlijke staat${END}`)],
  children: [any(`(?:mother|father|parent) of ${NUM}${END}`, `(?:mutter|vater) von ${NUM} ${KIDS}`, `(?:mère|père|madre|padre|mãe|pai) (?:de|di) ${NUM} ${KIDS}`, `(?:moeder|vader) van ${NUM} ${KIDS}`), new RegExp(`${START}${KIDS} ?: ?(?:${NUM}|none|no|keine|aucun|sin|nessuno|geen)${END}`, "iu")],
  "a nationality": [new RegExp(`${START}(?:nationality|citizenship|place of birth|ethnicity|ethnic origin)(?:${LABEL}|\\t|\\s*$)`, "iu"), new RegExp(`${START}race${LABEL}\\s*(?:white|black|asian|mixed|caucasian|hispanic|latin)`, "iu"),
    at("staatsangehörigkeit", "staatsbürgerschaft", "nationalität", "geburtsort", "nationalité", "lieu de naissance", "nacionalidad", "lugar de nacimiento", "nazionalità", "cittadinanza", "luogo di nascita", "nationaliteit", "geboorteplaats", "nacionalidade", "naturalidade", "local de nascimento")],
  "a gender": [new RegExp(`${START}(?:gender|sex|geschlecht|sexe|sexo|genre|género|gênero|sesso|geslacht)(?:${LABEL}|\\s)\\s*(?:male|female|man|woman|m|f|w|non-binary|männlich|weiblich|divers|homme|femme|masculin|féminin|hombre|mujer|masculino|femenino|feminino|maschi[ol]e?|femmin[ai]l?e?|mannelijk|vrouwelijk|vrouw)${END}`, "iu")],
  "a faith": [new RegExp(`${START}(?:religion|faith|denomination|glaube|religión|religione|religião|geloof|godsdienst|confession|confesión|confessione|confissão)${LABEL}${NO_MARK}`, "iu"), at("konfession", "religionszugehörigkeit", "religious affiliation")],
  "a health detail": [new RegExp(`${START}(?:(?:health|gesundheit|état de santé|santé|salud|salute|gezondheid|saúde)(?: status)?${LABEL}\\s*(?:good|excellent|very|fine|non|no |in good|gut|sehr|bonne?|excellente?|buen|buon|ottim|goed|boa|diab|asth|epil)|(?:disability|disabilities|behinderung|handicap|discapacidad|disabilità|deficiência)${LABEL})`, "iu"),
    new RegExp(`${START}(?:height|weight|größe|gewicht|taille|poids|altura|estatura|peso|altezza|lengte)${LABEL}\\s*\\d[\\d.,]* ?(?:m|cm|kg|ft|lbs?|st|['’′])`, "iu"), at("blood (?:group|type)", "blutgruppe", "groupe sanguin", "grupo sanguíneo", "gruppo sanguigno", "bloedgroep", "gesundheitszustand", "schwerbehindert", "schwerbehindertenausweis", "grad der behinderung", "rqth", "categori[ae] protett[ae]")],
};
/** The whole of a detail between two marks. */
const MARRIED = whole("(?:married|divorced|widowed)(?: (?:with|to|since) .*)?", "verheiratet(?: (?:mit|seit) .*)?", "geschieden", "verwitwet", "ledig", "marié(?:\\(?e\\)?)?", "célibataire", "divorcé(?:\\(?e\\)?)?", "veuve?", "pacsé(?:\\(?e\\)?)?", "casad[oa]", "solter[oa]", "divorciad[oa]", "viud[oa]", "coniugat[oa]", "sposat[oa]", "celibe", "nubile", "divorziat[oa]", "vedov[oa]", "gehuwd", "ongehuwd", "getrouwd", "alleenstaand", "gescheiden", "solteir[oa]", "viúv[oa]");
const SINGLE = whole("single", "unmarried", "in a relationship");
/** The same for what counts only beside a detail that is sure. A nationality that is a language too can stand in a list of languages. */
const NEAR: [called: string, re: RegExp][] = [
  ["an age", whole("aged? \\d{2}", "(?:1[5-9]|[2-7]\\d) (?:years|ans|años|anni|jahre(?: alt)?|jaar(?: oud)?|anos)")], ["a marital status", SINGLE], ["children", whole(`(?:(?:married|verheiratet) (?:with|mit) )?${NUM} (?:\\p{L}+ )?${KIDS}(?: ?\\(.*| aged? .*)?`, "kinderlos", "keine kinder", "no children", "sans enfants?", "sin hijos", "senza figli", "geen kinderen", "sem filhos")],
  ["a gender", whole("male", "female", "männlich", "weiblich", "homme", "femme", "hombre", "mujer", "maschio", "femmina", "vrouw", "man", "masculino", "feminino", "femenino", "masculin", "féminin")],
  ["a faith", whole("(?:roman )?catholic", "christian", "protestant", "muslim", "jewish", "hindu", "buddhist", "sikh", "atheist", "(?:römisch-?|röm\\.-? ?)?kath(?:olisch|\\.)", "ev(?:angelisch|\\.)", "protestantisch", "muslimisch", "jüdisch", "christlich", "konfessionslos", "catholique", "protestante", "musulman[eao]?", "juive?", "chrétien(?:ne)?", "católic[oa]", "cristian[oa]", "cattolic[oa]", "ebre[oa]", "katholiek", "protestants", "moslim", "joods", "muçulman[oa]")],
];
const PEOPLE = whole("(?:british|american|canadian|australian|new zealander|scottish|indian|pakistani|bangladeshi|nigerian|ghanaian|kenyan|south african|egyptian|moroccan|algerian|tunisian|syrian|lebanese|iranian|iraqi|afghan|israeli|jamaican|brazilian|mexican|colombian|argentin(?:e|ian)|peruvian|chilean|venezuelan|cuban|austrian|swiss|belgian|sri lankan|filipino|nepalese|ethiopian)(?: (?:citizen|national))?",
  "österreichisch|schweizerisch|österreicher(?:in)?|schweizer(?:in)?|deutscher?|belge|suisse|marocaine?|algérien(?:ne)?|tunisien(?:ne)?|canadien(?:ne)?|mexican[oa]|colombian[oa]|argentin[oa]|chilen[oa]|peruan[oa]|venezolan[oa]|belgische?|brasileir[oa]"), CITIZEN = new RegExp(`${START}(?:(?:british|american|canadian|australian|irish|indian|german|french|spanish|italian|dutch|portuguese|polish|romanian|nigerian|pakistani|brazilian|swiss|austrian|belgian) (?:citizen|national))${END}`, "iu");
const TONGUES = whole("english|french|german|spanish|italian|dutch|portuguese|polish|romanian|hungarian|bulgarian|greek|turkish|russian|ukrainian|chinese|japanese|korean|vietnamese|thai|swedish|norwegian|danish|finnish|czech|slovak|croatian|serbian|albanian|irish|welsh", "deutsch|englisch|französisch|spanisch|italienisch|türkisch|polnisch|russisch|niederländisch", "français(?:e)?|anglais|allemand|espagnole?|italienne?|portugaise?", "español(?:a)?|inglés|alemán|francés", "italian[oa]|inglese|tedesco|francese|spagnolo", "nederlandse?|engels|duits|frans", "portugu[eê]s(?:a)?|inglês|espanhol(?:a)?");
const ORDER = [...Object.keys(SURE)], PERSONAL = ["a date of birth", "an age", "a marital status", "children", "a nationality"];
const partsOf = (line: string) => line.split(/[|•·;,\t]|\s[/–—-]\s|\.(?=\s|$)| {3,}|:\s/).map((p) => p.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}).]+$/gu, "").trim()).filter(Boolean);

/** The kinds of private detail that stand in a CV, each once and in the same order. */
export function privateIn(text: string): string[] {
  const lines = text.normalize("NFC").replace(/[\u00ad\u200b]/g, "").split("\n").filter((l) => l.trim()).map((line) => ({ line, parts: partsOf(line), near: false })), found = new Set<string>();
  const met = (l: (typeof lines)[number], called: string) => { found.add(called); if (PERSONAL.includes(called)) l.near = true; };
  for (const l of lines) {
    for (const [called, all] of Object.entries(SURE)) if (all.some((re) => re.test(l.line))) met(l, called);
    const rest = NAMED.exec(l.line)?.[0].length ?? 0;
    if (rest) for (const [called, words] of [["a date of birth", BORN], ["an age", AGED]] as const) if (new RegExp(`^(?:${words})`, "iu").test(l.line.slice(rest))) met(l, called);
    // "Single" is a kind of room too, so on its own it needs the whole line.
    if (l.parts.some((p) => MARRIED.test(p)) || (l.parts.length === 1 && SINGLE.test(l.parts[0]!))) met(l, "a marital status");
    if (CITIZEN.test(l.line)) met(l, "a nationality");
  }
  // From each sure detail on to the lines beside it, and on from what is found there.
  for (let more = true; more; ) {
    more = false;
    for (const [n, l] of lines.entries()) {
      if (!l.near && !lines[n - 1]?.near && !lines[n + 1]?.near) continue;
      const here = l.near, own = l.parts.length === 1 || here, tongues = l.parts.filter((p) => TONGUES.test(p)).length;
      for (const [called, re] of NEAR) if (l.parts.some((p) => re.test(p))) met(l, called);
      if (l.parts.some((p) => PEOPLE.test(p)) || (own && tongues === 1 && l.parts.length < 8)) met(l, "a nationality");
      if (l.near && !here) more = true;
    }
  }
  return ORDER.filter((x) => found.has(x));
}
