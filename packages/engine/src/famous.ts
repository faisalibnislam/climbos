// Marketers whom nobody may be made to speak as, neither a critic of climbOS nor one that a team makes. Without anything else of the engine, since the backend looks here too.
/** Marketers whose names would sell a review as theirs. Those whose surname is a common word are only heard with their first name. */
const FAMOUS: [RegExp, string][] = [...["Godin", "Ogilvy", "Hormozi", "Dunford", "Vaynerchuk", "Kotler", "Cialdini", "Ritson", "Handley", "Kahneman", "Halbert", "Bernbach", "Sutherland", "Brunson", "Trout", "Schwartz"].map((n) => [new RegExp(`(?<![\\p{L}\\p{N}])${n}(?![\\p{L}\\p{N}])`, "u"), n] as [RegExp, string]),
  ...[["Byron", "Sharp"], ["Claude", "Hopkins"], ["Michael", "Porter"], ["Al", "Ries"], ["Leo", "Burnett"], ["Steve", "Jobs"], ["Donald", "Miller"], ["Neil", "Patel"], ["Simon", "Sinek"], ["Joanna", "Wiebe"]].map(([a, b]) => [new RegExp(`(?<![\\p{L}])${a}\\s+${b}(?![\\p{L}])`, "u"), `${a} ${b}`] as [RegExp, string])];
/** The famous marketer named here, unless the material itself names them. */
export const famous = (text: string, material = ""): string | null => FAMOUS.find(([find]) => find.test(text) && !find.test(material))?.[1] ?? null;
/** The famous marketer somebody means, however it is written: without capitals, with other letters that look alike or with something unseen in between. A word that is also a thing, such as trout, only counts with its capital. */
export function meant(text: string): string | null {
  const plain = text.normalize("NFKD").replace(/[\p{Cf}\p{Mn}]/gu, "").replace(/\s+/g, " "), big = plain.replace(/(?<!\p{L})\p{L}+/gu, (w) => w[0]!.toUpperCase() + w.slice(1).toLowerCase()), found = famous(big);
  return famous(plain) ?? (found === "Trout" ? null : found);
}

/** Well-known designers and writers on design. A council that spoke in their name would put words in a real person's mouth. A surname that is also a word or a common name is only heard with the first name. */
const DESIGNERS: [RegExp, string][] = ["Vignelli", "Sagmeister", "Spiekermann", "Tufte", "Fukasawa", "Aicher", "Tognazzini", "Wroblewski", "Zeldman", "Gothelf", "Weinschenk", "Yablonski", "Brockmann", "Bierut", "Zhuo", "Krug", "Moggridge", "Crouwel", "Draplin", "Eames",
  "Dieter Rams", "Don Norman", "Donald Norman", "Jakob Nielsen", "Jony Ive", "Jonathan Ive", "Paula Scher", "Paul Rand", "Susan Kare", "Milton Glaser", "Saul Bass", "David Carson", "Neville Brody", "Kenya Hara", "John Maeda", "Jessica Walsh", "Ellen Lupton", "Tibor Kalman", "Alan Cooper", "Jared Spool", "Brad Frost", "Matias Duarte", "Matías Duarte", "Jesse James Garrett", "Tim Brown", "Mike Monteiro", "Frank Chimero", "Ethan Marcotte", "Kate Moross", "April Greiman", "Massimo Vignelli", "Sara Wachter-Boettcher", "Torrey Podmajersky", "Heydon Pickering", "Marcy Sutton", "Luke W"].map((n) => [new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/ /g, "\\s+")}(?![\\p{L}\\p{N}])`, "u"), n]);
/** A rule or a law that goes by somebody's name says the same with the name in front, whichever way round it is put. In the material of a law firm the name is somebody else's. */
const WHO = "(Fitts|Hick|Jakob|Miller|Tesler|Nielsen|Norman)", LAWS = [new RegExp(`(?<![\\p{L}])${WHO}(?:['’]s?)\\s+(?:laws?|heuristics?|principles?|doors?)\\b`, "u"), new RegExp(`\\b(?:[Ll]aws?|[Hh]euristics?|[Pp]rinciples?|[Rr]ules?) (?:of|by) ${WHO}(?!\\p{L})`, "u")];
/** The well-known designer named here, unless the material itself names them. */
export const designer = (text: string, material = ""): string | null => DESIGNERS.find(([find]) => find.test(text) && !find.test(material))?.[1] ?? LAWS.map((x) => x.exec(text)).find((x) => x && !material.includes(x[1]!))?.[0] ?? null;
