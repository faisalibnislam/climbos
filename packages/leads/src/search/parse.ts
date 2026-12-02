// The fast, deterministic reading of a smart-search query (docs/intelligence-reference.md
// "Search"): patterns first (sizes, revenue, founding years, dates, scores,
// "at <company>", "using <tool>", "without <tool>", flags), then the longest
// known phrases (lexicon.ts) with context rules deciding between readings.
// What it is sure of becomes chips; what it isn't becomes a question with its
// best guess first; the rest stays keywords. Runs in well under a
// millisecond, so it runs on every keystroke in the window.

import { nearLabel, nearToParam, placeByName, placeLabel, timeInRoleLabel, timeInRoleToParam, toKm, type DistanceUnit, type TimeInRole } from "../directory-fields";
import {
  baseLexicon,
  COMMON_WORD_TECH,
  COMPANY_NOUNS,
  COUNTRY_NAME,
  DECISION_MAKERS,
  GENERIC_INDUSTRY_WORDS,
  NAMEISH_COUNTRIES,
  norm,
  SECTOR_JARGON,
  PEOPLE_NOUNS,
  sizeWord,
  STATE_OR_CITY,
  STOPWORDS,
  techKey,
  type Entry,
} from "./lexicon";
import { fieldsFor, PAGE_LABEL } from "./pages";
import {
  APPLY_AT,
  ASK_AT,
  chipId,
  FIELD_LABEL,
  type Ambiguity,
  type Chip,
  type Choice,
  type DynamicVocab,
  type Field,
  type MeaningRequest,
  type PageId,
  type ParseResult,
  type Range,
} from "./types";

export type Token = { raw: string; n: string; start: number; end: number; upper: boolean; cap: boolean };

/** Words with their places in the text. Hyphens and slashes split words ("C-suite" is "c suite"). */
export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  const re = /[\p{L}\p{N}][\p{L}\p{N}+#.'’]*/gu;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let raw = m[0];
    // A sentence's full stop isn't part of the word; "U.S." and "node.js" keep theirs.
    while (raw.endsWith(".") && !/^(\p{L}\.)+$/u.test(raw)) raw = raw.slice(0, -1);
    while (raw.endsWith("'") || raw.endsWith("’")) raw = raw.slice(0, -1);
    const n = norm(raw);
    if (!n) continue;
    for (const [i, part] of n.split(" ").entries()) {
      out.push({ raw: i === 0 ? raw : part, n: part, start: m.index, end: m.index + raw.length, upper: raw.length >= 2 && raw === raw.toUpperCase() && /\p{Lu}/u.test(raw), cap: /^\p{Lu}/u.test(raw) });
    }
  }
  return out;
}

const DAYS_WINDOWS = [7, 30, 90, 180, 365];
/** Signals keep these windows: a date phrase snaps up to the next one. */
export const snapDays = (d: number) => DAYS_WINDOWS.find((w) => d <= w) ?? 365;

// Pattern pieces over normalised words (lexicon.ts norm: no punctuation, lowercase, accents off).
const GT = String.raw`(?:more than|over|above|at least|greater than|min|minimum|mehr als|uber|ab|mindestens|plus de|au moins|mas de|al menos|piu di|almeno|meer dan|minstens|mais de|pelo menos|fler an|gt)`;
const LT = String.raw`(?:under|less than|fewer than|below|up to|at most|max|maximum|weniger als|unter|bis zu|hochstens|moins de|jusqu a|menos de|hasta|meno di|fino a|minder dan|tot|ate|farre an|lt)`;
const NUM = String.raw`(\d{1,3}(?: \d{3})+|\d+(?:\.\d+)?)(k|m|mm|mn|b|bn|thousand|million|millions|billion|billions|mio|mrd)?`;
const EMP = String.raw`(?:employees|employee|staff|people|workers|headcount|emp|fte|ftes|mitarbeiter|mitarbeitern|mitarbeitende|angestellte|beschaftigte|salaries|employes|empleados|trabajadores|dipendenti|medewerkers|werknemers|funcionarios|empregados|anstallda)`;
const REV = String.raw`(?:revenue|revenues|turnover|annual revenue|arr|umsatz|jahresumsatz|chiffre d affaires|facturacion|fatturato|omzet|faturamento|omsattning|sales)`;
const YEAR = String.raw`((?:19|20)\d\d)`;
const FOUNDED = String.raw`(?:founded|established|started|incorporated|gegrundet|fondee|fonde|fundada|fundado|fondata|fondato|opgericht|grundat)`;

const UNIT: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, mn: 1e6, million: 1e6, millions: 1e6, mio: 1e6, b: 1e9, bn: 1e9, billion: 1e9, billions: 1e9, mrd: 1e9 };
const num = (n: string, unit?: string) => Number(n.replace(/ /g, "")) * (unit ? (UNIT[unit] ?? 1) : 1);

type Found = { from: number; to: number; chips: PartialChip[]; ask?: { question: string; choices: { label: string; chips: PartialChip[] }[] } };
type PartialChip = Omit<Chip, "id" | "span" | "source"> & { source?: Chip["source"] };
type Pat = { re: RegExp; make: (m: RegExpExecArray) => Omit<Found, "from" | "to"> | null };

const rangeLabel = (r: Range, fmt: (n: number) => string) =>
  r.min !== undefined && r.max !== undefined ? (r.min === r.max ? fmt(r.min) : `${fmt(r.min)}–${fmt(r.max)}`) : r.min !== undefined ? `${fmt(r.min)}+` : `Up to ${fmt(r.max!)}`;
const compact = (n: number) => (n >= 1e9 ? `${+(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}k` : String(n));
const money = (n: number) => `$${compact(n)}`;
const rangeChip = (field: Field, r: Range, conf: number, fmt: (n: number) => string = compact): PartialChip => ({ field, values: [], range: r, labels: [rangeLabel(r, fmt)], confidence: conf });

/** Patterns over the normalised words: each match covers whole words. */
function patterns(ntext: string, page: PageId, now: Date, unit: DistanceUnit = "km"): { re: RegExp; make: (m: RegExpExecArray) => Omit<Found, "from" | "to"> | null }[] {
  const year = now.getUTCFullYear();
  const days = (n: number, unit: string) => n * (/^(day|tag|jour|dia|giorn|dag)/.test(unit) ? 1 : /^(week|woche|wochen|semaine|semana|settiman|weken|week)/.test(unit) ? 7 : /^(month|monat|mois|mes|mesi|maand|mese)/.test(unit) ? 30 : 365);
  const sinceChip = (d: number, conf = 0.9): PartialChip => ({ field: "since_days", values: [String(snapDays(d))], labels: [d <= 1 ? "Today" : `Last ${snapDays(d)} days`], confidence: conf });
  const list: Pat[] = [
    ...rolePatterns(ntext, page, now),
    ...nearPatterns(page, unit),
    // Employees.
    { re: new RegExp(String.raw`\b(?:with )?${GT} ${NUM} ${EMP}\b`, "g"), make: (m) => ({ chips: [rangeChip("employees", { min: Math.floor(num(m[1]!, m[2])) + 1 }, 0.95)] }) },
    { re: new RegExp(String.raw`\b${NUM}\+ ${EMP}\b|\b${NUM} (?:plus|or more) ${EMP}\b`, "g"), make: (m) => ({ chips: [rangeChip("employees", { min: Math.floor(num(m[1] ?? m[3]!, m[2] ?? m[4])) }, 0.95)] }) },
    { re: new RegExp(String.raw`\b(?:with )?${LT} ${NUM} ${EMP}\b`, "g"), make: (m) => ({ chips: [rangeChip("employees", { max: Math.floor(num(m[1]!, m[2])) }, 0.95)] }) },
    { re: new RegExp(String.raw`\b${EMP} (?:of )?${GT} ${NUM}\b`, "g"), make: (m) => ({ chips: [rangeChip("employees", { min: Math.floor(num(m[1]!, m[2])) + 1 }, 0.95)] }) },
    { re: new RegExp(String.raw`\b${EMP} (?:of )?${LT} ${NUM}\b`, "g"), make: (m) => ({ chips: [rangeChip("employees", { max: Math.floor(num(m[1]!, m[2])) }, 0.95)] }) },
    {
      re: new RegExp(String.raw`\b(?:between )?${NUM} (?:to |and |bis |a |et |y |e |tot |till )?${NUM} ${EMP}\b`, "g"),
      make: (m) => {
        const lo = num(m[1]!, m[2] ?? m[4]);
        const hi = num(m[3]!, m[4]);
        return lo <= hi ? { chips: [rangeChip("employees", { min: Math.floor(lo), max: Math.floor(hi) }, 0.95)] } : null;
      },
    },
    {
      // "50 employees": about that many, asked.
      re: new RegExp(String.raw`\b${NUM} ${EMP}\b`, "g"),
      make: (m) => {
        const n = Math.floor(num(m[1]!, m[2]));
        const band = [10, 50, 200, 500, 1000, 5000, 10000].find((b) => n <= b);
        const lo = band === undefined ? 10001 : [1, 11, 51, 201, 501, 1001, 5001][[10, 50, 200, 500, 1000, 5000, 10000].indexOf(band)]!;
        const about = rangeChip("employees", band === undefined ? { min: lo } : { min: lo, max: band }, 0.7);
        const atLeast = rangeChip("employees", { min: n }, 0.6);
        return { chips: [], ask: { question: `Did you mean companies of about ${n} people, or at least ${n}?`, choices: [{ label: `Employees ${about.labels[0]}`, chips: [about] }, { label: `Employees ${atLeast.labels[0]}`, chips: [atLeast] }] } };
      },
    },
    // Revenue.
    { re: new RegExp(String.raw`\b${REV} (?:of )?${GT} ${NUM}\b`, "g"), make: (m) => ({ chips: [rangeChip("revenue", { min: num(m[1]!, m[2]) }, 0.95, money)] }) },
    { re: new RegExp(String.raw`\b${REV} (?:of )?${LT} ${NUM}\b`, "g"), make: (m) => ({ chips: [rangeChip("revenue", { max: num(m[1]!, m[2]) }, 0.95, money)] }) },
    { re: new RegExp(String.raw`\b(?:making|earning|doing|with) ${GT} ${NUM}(?: (?:in )?${REV})?\b`, "g"), make: (m) => (m[2] || /revenue|turnover|arr|umsatz|sales/.test(m[0]) ? { chips: [rangeChip("revenue", { min: num(m[1]!, m[2]) }, 0.9, money)] } : null) },
    { re: new RegExp(String.raw`\b${GT} ${NUM} (?:in |of )?${REV}\b`, "g"), make: (m) => ({ chips: [rangeChip("revenue", { min: num(m[1]!, m[2]) }, 0.95, money)] }) },
    { re: new RegExp(String.raw`\b${LT} ${NUM} (?:in |of )?${REV}\b`, "g"), make: (m) => ({ chips: [rangeChip("revenue", { max: num(m[1]!, m[2]) }, 0.95, money)] }) },
    { re: new RegExp(String.raw`\b${NUM}\+ ${REV}\b`, "g"), make: (m) => ({ chips: [rangeChip("revenue", { min: num(m[1]!, m[2]) }, 0.95, money)] }) },
    {
      re: new RegExp(String.raw`\b${REV} (?:between |of )?${NUM} (?:to |and |-)?${NUM}\b`, "g"),
      make: (m) => {
        const lo = num(m[1]!, m[2] ?? m[4]);
        const hi = num(m[3]!, m[4]);
        return lo < hi ? { chips: [rangeChip("revenue", { min: lo, max: hi }, 0.95, money)] } : null;
      },
    },
    // Founded.
    { re: new RegExp(String.raw`\b${FOUNDED} (?:after|since|ab|seit|nach|apres|depuis|despues de|desde|dopo|dal|na|sinds|apos|efter) ${YEAR}\b`, "g"), make: (m) => ({ chips: [rangeChip("founded", { min: Number(m[1]) + (/after|nach|apres|despues|dopo|na\b|apos|efter/.test(m[0]) ? 1 : 0) }, 0.95, String)] }) },
    { re: new RegExp(String.raw`\b${FOUNDED} (?:before|vor|avant|antes de|prima del|voor|antes|fore) ${YEAR}\b`, "g"), make: (m) => ({ chips: [rangeChip("founded", { max: Number(m[1]) - 1 }, 0.95, String)] }) },
    { re: new RegExp(String.raw`\b${FOUNDED} (?:in )?${YEAR}\b`, "g"), make: (m) => ({ chips: [rangeChip("founded", { min: Number(m[1]), max: Number(m[1]) }, 0.95, String)] }) },
    { re: new RegExp(String.raw`\b${FOUNDED} (?:in )?(?:the )?(?:last|past|letzten|derniers|ultimos|ultimi|laatste) (\d{1,2}) (?:years|year|jahren|jahre|ans|annees|anos|anni|jaar)\b`, "g"), make: (m) => ({ chips: [rangeChip("founded", { min: year - Number(m[1]) }, 0.95, String)] }) },
    { re: /\b(?:newly founded|recently founded|young companies|new companies)\b/g, make: () => ({ chips: [rangeChip("founded", { min: year - 3 }, 0.8, String)] }) },
    // Dates (Signals: how recent).
    { re: /\b(?:today|heute|aujourd hui|hoy|oggi|vandaag|hoje|idag|yesterday|gestern|hier|ayer|ieri|gisteren|ontem|igar)\b/g, make: () => ({ chips: [sinceChip(1)] }) },
    { re: /\b(?:this week|past week|last week|diese woche|letzte woche|cette semaine|la semaine derniere|esta semana|la semana pasada|questa settimana|la settimana scorsa|deze week|vorige week|denna vecka)\b/g, make: () => ({ chips: [sinceChip(7)] }) },
    { re: /\b(?:this month|past month|last month|diesen monat|letzten monat|im letzten monat|ce mois ci|ce mois|le mois dernier|este mes|el mes pasado|questo mese|il mese scorso|deze maand|vorige maand|este mes|o mes passado|denna manad)\b/g, make: () => ({ chips: [sinceChip(30)] }) },
    { re: /\b(?:this quarter|past quarter|last quarter|dieses quartal|letztes quartal|ce trimestre|este trimestre|questo trimestre|dit kwartaal)\b/g, make: () => ({ chips: [sinceChip(90)] }) },
    { re: /\b(?:this year|past year|last year|dieses jahr|letztes jahr|cette annee|l annee derniere|este ano|el ano pasado|quest anno|l anno scorso|dit jaar|vorig jaar|i ar)\b/g, make: () => ({ chips: [sinceChip(365)] }) },
    { re: new RegExp(String.raw`\b(?:in )?(?:the )?(?:last|past|previous|letzten|derniers|dernieres|ultimos|ultimas|ultimi|ultime|laatste|afgelopen|senaste) (\d{1,3}) (days|day|weeks|week|months|month|years|year|tagen|tage|wochen|monaten|monate|jours|semaines|mois|dias|semanas|meses|giorni|settimane|mesi|dagen|weken|maanden|dagar|veckor|manader)\b`, "g"), make: (m) => ({ chips: [sinceChip(days(Number(m[1]), m[2]!))] }) },
    { re: /\b(?:recent|recently|lately|kurzlich|recemment|recientes|reciente|recenti|recente|onlangs)\b/g, make: () => ({ chips: [sinceChip(30, 0.8)] }) },
    // Scores.
    { re: new RegExp(String.raw`\b(?:fit )?(?:score|scored|scoring)(?: of)? ${GT} (\d{1,3})\b`, "g"), make: (m) => (Number(m[1]) <= 100 ? { chips: [{ field: "min_score", values: [m[1]!], labels: [`${m[1]}+`], confidence: 0.95 }] } : null) },
    { re: new RegExp(String.raw`\b(?:intent|intent score)(?: of)? ${GT} (\d{1,3})\b`, "g"), make: (m) => (Number(m[1]) <= 100 && page === "intent" ? { chips: [{ field: "min_score", values: [m[1]!], labels: [`Intent ${m[1]}+`], confidence: 0.95 }] } : null) },
    { re: new RegExp(String.raw`\b(?:strength|stronger than|strength of) (?:${GT} )?(\d{1,3})\b`, "g"), make: (m) => (Number(m[1]) <= 100 && page === "signals" ? { chips: [{ field: "min_score", values: [m[1]!], labels: [`Strength ${m[1]}+`], confidence: 0.95 }] } : null) },
    // Flags.
    { re: /\b(?:verified|valid|deliverable) (?:emails?|e mails?|email address(?:es)?)\b|\bverifizierte e mails?\b|\bemails? (?:verifies|verifiees|verificados)\b/g, make: () => ({ chips: [{ field: "email_verified", values: ["true"], labels: ["Verified"], confidence: 0.95 }] }) },
    { re: /\b(?:with|has|have|having|mit|avec|con|met|com) (?:an |a |)(?:emails?|e mails?|email address(?:es)?|correo|correos)\b/g, make: () => ({ chips: [{ field: "has_email", values: ["true"], labels: ["Has email"], confidence: 0.95 }] }) },
    { re: /\b(?:with|has|have|having|mit|avec|con|met|com) (?:a |)(?:phones?|phone numbers?|mobile numbers?|telefon|telefonnummer|telephone|telefono|telefoon)\b/g, make: () => ({ chips: [{ field: "has_phone", values: ["true"], labels: ["Has phone"], confidence: 0.95 }] }) },
    { re: /\b(?:with|has|have|on|having|mit|avec|con|met|com) (?:a |)linkedin(?: profiles?)?\b|\blinkedin profiles?\b/g, make: () => ({ chips: [{ field: "has_linkedin", values: ["true"], labels: ["Has LinkedIn"], confidence: 0.95 }] }) },
    { re: /\b(?:not enriched|unenriched|not yet enriched|never enriched)\b/g, make: () => ({ chips: [{ field: "enriched", values: ["no"], labels: ["Not yet"], confidence: 0.95 }] }) },
    { re: /\benriched\b/g, make: () => ({ chips: [{ field: "enriched", values: ["yes"], labels: ["Yes"], confidence: 0.9 }] }) },
    { re: /\b(?:still open|open only|only open|closing soon|open tenders?|currently open|offen|ouverts?|abiertas?|aperti|open aanbestedingen)\b/g, make: () => ({ chips: [{ field: "open_only", values: ["true"], labels: ["Open only"], confidence: 0.9 }] }) },
    { re: /\b(?:closed ones too|including closed|closed too|and closed)\b/g, make: () => ({ chips: [{ field: "open_only", values: ["false"], labels: ["Closed ones too"], confidence: 0.9 }] }) },
    // Intent tiers (Companies) and bands (Intent).
    { re: /\b(?:very high intent|very hot)\b/g, make: () => ({ chips: [{ field: "intent", values: ["very_high"], labels: ["Very high"], confidence: 0.95 }] }) },
    { re: /\b(?:high intent|hot)\b/g, make: () => ({ chips: [{ field: "intent", values: ["high"], labels: ["High"], confidence: 0.9 }] }) },
    { re: /\b(?:medium intent|warm)\b/g, make: () => ({ chips: [{ field: "intent", values: ["medium"], labels: ["Medium"], confidence: 0.9 }] }) },
    { re: /\b(?:low intent|cold)\b/g, make: () => ({ chips: [{ field: "intent", values: ["low"], labels: ["Low"], confidence: 0.9 }] }) },
    { re: /\b(?:spiking|spike|spikes|surging|surge)\b/g, make: () => ({ chips: [{ field: "trend", values: ["spike"], labels: ["Spike"], confidence: 0.9 }] }) },
    { re: /\b(?:rising|growing intent|increasing|heating up|steigend|en hausse|en aumento|in crescita|stijgend)\b/g, make: () => ({ chips: [{ field: "trend", values: ["rising"], labels: ["Rising"], confidence: 0.9 }] }) },
    { re: /\b(?:falling|cooling|cooling off|declining|dropping|fallend|en baisse|en descenso|in calo|dalend)\b/g, make: () => ({ chips: [{ field: "trend", values: ["falling"], labels: ["Falling"], confidence: 0.9 }] }) },
    // Statuses (Opportunities and Tenders).
    { re: /\b(?:saved|bookmarked)\b/g, make: () => ({ chips: [{ field: "status", values: ["saved"], labels: ["Saved"], confidence: 0.9 }] }) },
    { re: /\b(?:dismissed|ignored)\b/g, make: () => ({ chips: [{ field: "status", values: ["dismissed"], labels: ["Dismissed"], confidence: 0.9 }] }) },
    { re: /\b(?:won)\b/g, make: () => ({ chips: [{ field: "status", values: ["won"], labels: ["Won"], confidence: 0.9 }] }) },
    { re: /\b(?:lost)\b/g, make: () => ({ chips: [{ field: "status", values: ["lost"], labels: ["Lost"], confidence: 0.9 }] }) },
    { re: /\b(?:reviewed)\b/g, make: () => ({ chips: [{ field: "status", values: ["reviewed"], labels: ["Reviewed"], confidence: 0.9 }] }) },
    // Tender sources.
    { re: /\b(?:ted|tenders electronic daily)\b/g, make: () => (page === "tenders" ? { chips: [{ field: "source", values: ["ted"], labels: ["TED"], confidence: 0.85 }] } : null) },
    { re: /\b(?:sam\.gov|sam gov|sam)\b/g, make: () => (page === "tenders" ? { chips: [{ field: "source", values: ["sam_gov"], labels: ["SAM.gov"], confidence: 0.85 }] } : null) },
    { re: /\bfind a tender\b/g, make: () => ({ chips: [{ field: "source", values: ["find_a_tender"], labels: ["Find a Tender"], confidence: 0.9 }] }) },
    { re: /\bcontracts finder\b/g, make: () => ({ chips: [{ field: "source", values: ["contracts_finder"], labels: ["Contracts Finder"], confidence: 0.9 }] }) },
  ];
  return list.filter((p) => p.re.test(ntext) && ((p.re.lastIndex = 0), true));
}

// ---------------------------------------------------------------------------
// Time in role and distance (owner, 2026-12-02): "CTOs who started this year", "new VPs of sales in the last 6
// months", "near Chicago", "within 50 miles of Austin". Only on pages with those filters (Find, People); they run
// before the date patterns, which would otherwise read "this year" as Signals' "When".
// ---------------------------------------------------------------------------

const pad2 = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
/** A window of time phrase (normalised words). */
const WINDOW = String.raw`(this year|this month|this quarter|last year|last month|recently|lately|(?:the )?(?:last|past) (\d{1,3}) (days?|weeks?|months?|years?)|((?:19|20)\d\d))`;
/** Words that make the words around them about starting a role. */
const ROLE_CUE = /\b(?:years? in (?:the |their )?(?:role|job|post|position)|in (?:the |their )?(?:role|job|post|position) (?:for )?(?:more|over|less|under|at least)|(?:who|that|they)(?: (?:have|has|recently|just))? (?:started|joined|began)|started (?:as|in (?:a|the|their|this) (?:new )?(?:role|job|position|post))|newly (?:appointed|hired)|recently (?:appointed|hired)|new in (?:their |the )?role|new (?!york|zealand|jersey|orleans|mexico|hampshire|delhi|south wales|brunswick|haven|caledonia|compan|business|startup|product|office|location|website|ads?\b|stack|leadership|executive|hire at|funding|round))\b/;
const NOT_AFTER_NEW = "(?!york|zealand|jersey|orleans|mexico|hampshire|delhi|south wales|brunswick|haven|caledonia|compan|business|startup|product|office|location|website|ads?\\b|stack|leadership|executive|hire at|funding|round)";

function windowToRole(m: RegExpExecArray, at: number, now: Date): TimeInRole | null {
  const w = m[at]!;
  const y = now.getUTCFullYear(), mo = now.getUTCMonth();
  if (w === "this year") return { from: `${y}-01-01` };
  if (w === "last year") return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
  if (w === "this month") return { from: `${y}-${pad2(mo + 1)}-01` };
  if (w === "last month") return { from: ymd(new Date(Date.UTC(y, mo - 1, 1))), to: ymd(new Date(Date.UTC(y, mo, 0))) };
  if (w === "this quarter") return { from: ymd(new Date(Date.UTC(y, Math.floor(mo / 3) * 3, 1))) };
  if (w === "recently" || w === "lately") return { preset: "3m" };
  if (m[at + 3]) return { from: `${m[at + 3]}-01-01`, to: `${m[at + 3]}-12-31` };
  const n = Number(m[at + 1]);
  const u = m[at + 2] ?? "";
  if (!n) return null;
  const months = /^day/.test(u) ? n / 30 : /^week/.test(u) ? (n * 7) / 30 : /^month/.test(u) ? n : n * 12;
  if (months <= 3) return { preset: "3m" };
  if (months <= 6) return { preset: "6m" };
  if (months <= 12) return { preset: "12m" };
  return { from: ymd(new Date(Date.UTC(y, mo - Math.round(months), now.getUTCDate()))) };
}

const roleChip = (t: TimeInRole, confidence = 0.9): PartialChip => ({ field: "time_in_role", values: [timeInRoleToParam(t)], labels: [timeInRoleLabel(t)], confidence });

function rolePatterns(ntext: string, page: PageId, now: Date): Pat[] {
  if (!fieldsFor(page).has("time_in_role") || !ROLE_CUE.test(ntext)) return [];
  const hasWindow = new RegExp(String.raw`\b${WINDOW}\b`).test(ntext);
  return [
    // "who started this year", "who joined in the last 6 months", "started in a new role in 2025".
    {
      re: new RegExp(String.raw`\b(?:(?:who|that|they) )?(?:(?:have|has|recently|just) )?(?:started|joined|began)(?: (?:as|in) (?:a |the |their |this )?(?:new )?(?:role|job|position|post))?(?: (?:in|during|within|over|since))? ${WINDOW}\b`, "g"),
      make: (m) => {
        const t = windowToRole(m, 1, now);
        return t ? { chips: [roleChip(t, 0.95)] } : null;
      },
    },
    // "over 3 years in role", "in their role for more than 5 years", "less than a year in role".
    {
      re: new RegExp(String.raw`\b(?:${GT} (\d{1,2}) years? in (?:the |their )?(?:role|job|post|position)|in (?:the |their )?(?:role|job|post|position) (?:for )?${GT} (\d{1,2}) years?)\b`, "g"),
      make: (m) => {
        const n = Number(m[1] ?? m[2]);
        if (n >= 3) return { chips: [roleChip({ preset: "3y+" })] };
        return { chips: [roleChip({ to: ymd(new Date(Date.UTC(now.getUTCFullYear() - n, now.getUTCMonth(), now.getUTCDate()))) })] };
      },
    },
    { re: /\b(?:less than|under|fewer than) (?:a|one|1) years? in (?:the |their )?(?:role|job|post|position)\b/g, make: () => ({ chips: [roleChip({ preset: "12m" })] }) },
    // "new VPs", "newly appointed CFOs", "new in role": the last 3 months, unless a window says otherwise.
    {
      re: new RegExp(String.raw`\b(?:new in (?:their |the )?role|newly (?:appointed|hired)|recently (?:appointed|hired)|new ${NOT_AFTER_NEW}(?=\w))`, "g"),
      make: (m) => {
        // "new" itself is used up (it isn't a keyword); the chip comes from the window when there is one.
        const words = m[0].trim();
        return hasWindow ? { chips: [] } : words === "new" || words.startsWith("new") || words.startsWith("newly") || words.startsWith("recently") ? { chips: [roleChip({ preset: "3m" }, 0.85)] } : null;
      },
    },
    // The window after "new VPs of sales …".
    {
      re: new RegExp(String.raw`\b(?:(?:in|during|within|over|since) )?${WINDOW}\b`, "g"),
      make: (m) => {
        const t = windowToRole(m, 1, now);
        return t ? { chips: [roleChip(t, 0.9)] } : null;
      },
    },
  ];
}

const STOP_AFTER_PLACE = String.raw`(?= (?:in|at|with|who|that|and|working|from|using|on|for|whose|which)\b|$)`;

function nearPatterns(page: PageId, unit: DistanceUnit): Pat[] {
  if (!fieldsFor(page).has("near")) return [];
  const chipFor = (placeWords: string, km: number, u: DistanceUnit): Omit<Found, "from" | "to"> | null => {
    const words = placeWords.trim().split(" ");
    // The longest run of words that names a place ("new york" before "new").
    for (let n = Math.min(4, words.length); n >= 1; n--) {
      const place = placeByName(words.slice(0, n).join(" "));
      if (!place) continue;
      if (n < words.length) return null;
      const near = { lat: place.lat, lng: place.lng, km: Math.round(km * 10) / 10, label: placeLabel(place), unit: u };
      return { chips: [{ field: "near", values: [nearToParam(near)], labels: [nearLabel(near)], confidence: 0.95 }] };
    }
    return null;
  };
  return [
    {
      re: new RegExp(String.raw`\bwithin (\d{1,3}) ?(miles?|mi|km|kms|kilometers?|kilometres?) (?:of|from|around) ([a-z][a-z ]{1,40}?)${STOP_AFTER_PLACE}`, "g"),
      make: (m) => {
        const u: DistanceUnit = /^mi/.test(m[2]!) ? "mi" : "km";
        return chipFor(m[3]!, toKm(Number(m[1]), u), u);
      },
    },
    {
      re: new RegExp(String.raw`\b(?:near|close to|nearby|around) ([a-z][a-z ]{1,40}?)${STOP_AFTER_PLACE}`, "g"),
      // "near Chicago": 50 km, or 30 miles where miles are used.
      make: (m) => chipFor(m[1]!, unit === "mi" ? toKm(30, "mi") : 50, unit),
    },
  ];
}

/** "people who run IT", "who's in charge of payroll": a role in words, for meaning (title expansion). */
/** Fields whose words are everyday words elsewhere: no note when the page lacks them. */
const QUIET = new Set<Field>(["status", "intent", "trend", "open_only", "enriched", "source", "min_score"]);

const ROLE_RE = /\b(?:who|that|people who|folks who|those who|person who|wer|qui|que|chi|die)(?: s| is| are)? (run|runs|running|lead|leads|leading|head|heads|manage|manages|managing|own|owns|oversee|oversees|overseeing|handle|handles|look after|looks after|are in charge of|is in charge of|in charge of|are responsible for|is responsible for|responsible for|work in|works in|working in|work on|works on|leiten|leitet|dirigent|dirigen|gestiscono) (.+?)(?= (?:in|at|with|from|bei|chez|en|im|from|and|using|on)\b|$)/g;
const LEADS_VERB = /run|lead|head|charge|own|oversee|leiten|leitet|dirig|gestisc/;

/** Words that make the words before or after them a place ("in Berlin", "based in Ohio"). */
const PLACE_CUES = new Set(["in", "from", "based", "located", "near", "around", "aus", "im", "en", "de", "a", "au", "aux", "da", "di", "nel", "nella", "uit", "i", "fran", "dans"]);
const TECH_CUES = new Set(["using", "uses", "use", "used", "on", "runs", "running", "with", "built", "powered", "nutzen", "nutzt", "mit", "utilisant", "utilisent", "avec", "usando", "usan", "con", "utilizzano", "met", "gebruiken", "som", "anvander"]);
const NOT_CUES = ["without", "not using", "not on", "no", "dont use", "don t use", "doesnt use", "doesn t use", "do not use", "does not use", "that dont use", "not", "ohne", "nicht", "sans", "sin", "senza", "zonder", "sem", "utan"];

export type ParseOptions = { page: PageId; vocab?: DynamicVocab; now?: Date; /** Miles or kilometres for "near X" (the Mac's region). */ unit?: DistanceUnit };

/** Reads a query the fast way: patterns and known words only. */
export function parseQuery(text: string, opts: ParseOptions): ParseResult {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const page = opts.page;
  const fields = fieldsFor(page);
  const now = opts.now ?? new Date();
  const src = text.slice(0, 300);
  const toks = tokenize(src);
  const used: boolean[] = toks.map(() => false);
  const chips: Chip[] = [];
  const ambiguities: Ambiguity[] = [];
  const notes = new Set<string>();
  const meaning: MeaningRequest[] = [];
  const keepWords = new Set<number>(); // words that stay keywords even though recognised (asked, or not a filter here)

  // Normalised text with each word's place in it.
  const at: [number, number][] = [];
  let ntext = "";
  for (const t of toks) {
    if (ntext) ntext += " ";
    at.push([ntext.length, ntext.length + t.n.length]);
    ntext += t.n;
  }
  const wordsIn = (a: number, b: number) => {
    const out: number[] = [];
    at.forEach(([s, e], i) => {
      if (s >= a && e <= b) out.push(i);
    });
    return out;
  };
  const spanOf = (ws: number[]): [number, number] => [toks[ws[0]!]!.start, toks[ws[ws.length - 1]!]!.end];
  const textOf = (ws: number[]) => src.slice(...spanOf(ws));

  const finish = (p: PartialChip, ws: number[]): Chip => ({ ...p, id: chipId(p.field, p.values, p.range), span: spanOf(ws), source: p.source ?? "rule" });
  const unsupported = (f: Field) => {
    notes.add(`${FIELD_LABEL[f]} isn't a filter on ${PAGE_LABEL[page]}: those words are searched as keywords.`);
  };
  const place = (ws: number[], c: PartialChip[], ask?: Found["ask"]) => {
    const ok = c.filter((x) => fields.has(x.field));
    // Everyday words ("saved", "hot", "lost") only mean a filter on pages that have it: elsewhere they're just words.
    if (c.length && !ok.length && !ask && c.every((x) => QUIET.has(x.field))) return;
    if (c.length && !ok.length && !ask) {
      for (const x of c) unsupported(x.field);
      for (const w of ws) keepWords.add(w);
      ws.forEach((w) => (used[w] = true));
      return;
    }
    ws.forEach((w) => (used[w] = true));
    if (ask) {
      const choices = ask.choices.map((ch) => ({ label: ch.label, chips: ch.chips.filter((x) => fields.has(x.field)) })).filter((ch) => ch.chips.length);
      if (choices.length) addAsk(ws, ask.question, choices.map((ch) => ({ label: ch.label, chips: ch.chips.map((x) => finish(x, ws)) })));
      else for (const w of ws) keepWords.add(w);
    }
    for (const x of ok) chips.push(finish(x, ws));
  };
  const addAsk = (ws: number[], question: string, choices: { label: string; chips: Chip[]; keywords?: string }[]) => {
    const words = textOf(ws);
    const id = `ask:${spanOf(ws).join("-")}`;
    const all: Choice[] = choices.map((c, i) => ({ id: `${id}:${i}`, label: c.label, chips: c.chips, keywords: c.keywords }));
    all.push({ id: `${id}:kw`, label: page === "find" || page === "people" ? `Keyword “${words}”` : `Records that mention “${words}”`, chips: [], keywords: words });
    ambiguities.push({ id, span: spanOf(ws), text: words, question, choices: all });
    for (const w of ws) keepWords.add(w);
  };

  // 1. Patterns.
  for (const p of patterns(ntext, page, now, opts.unit)) {
    for (let m = p.re.exec(ntext); m; m = p.re.exec(ntext)) {
      const ws = wordsIn(m.index, m.index + m[0].length);
      if (!ws.length || ws.some((w) => used[w])) continue;
      const made = p.make(m);
      if (!made) continue;
      place(ws, made.chips, made.ask);
    }
  }

  // 2. A role in words ("people who run IT"): the rules' reading now, meaning's later.
  ROLE_RE.lastIndex = 0;
  for (let m = ROLE_RE.exec(ntext); m; m = ROLE_RE.exec(ntext)) {
    if (!fields.has("title_like") && !fields.has("seniority")) break;
    const all = wordsIn(m.index, m.index + m[0].length);
    if (!all.length || all.some((w) => used[w])) continue;
    const objStart = m.index + m[0].length - m[2]!.length;
    const obj = wordsIn(objStart, m.index + m[0].length);
    const what = textOf(obj);
    const leads = LEADS_VERB.test(m[1]!);
    const lx = baseLexicon();
    const dept = lx.get(norm(what)).find((e) => e.field === "department");
    const fallback: PartialChip[] = [];
    if (leads && fields.has("seniority")) fallback.push({ field: "seniority", values: ["c_suite", "vp", "head", "director"], labels: ["Leadership"], confidence: 0.85 });
    if (dept && fields.has("department")) fallback.push({ field: "department", values: dept.values, labels: dept.labels, confidence: 0.85 });
    all.forEach((w) => (used[w] = true));
    const placed = fallback.map((x) => finish(x, all));
    chips.push(...placed);
    if (!dept) for (const w of obj) keepWords.add(w);
    const summary = leads ? `${what} leadership` : /manag/.test(m[1]!) ? `${what} management` : what;
    meaning.push({ kind: "role", text: m[0], span: spanOf(all), summary: summary.replace(/^\p{L}/u, (c) => c.toUpperCase()), replaces: placed.map((c) => c.id) });
  }

  // 3. "at <Company>" (capitalised words or a domain), before places so "at Berlin Partner" is a company.
  toks.forEach((tk, i) => {
    if (used[i] || !["at", "bei", "chez", "presso"].includes(tk.n) || !fields.has("company")) return;
    const ws: number[] = [];
    for (let j = i + 1; j < toks.length && ws.length < 5; j++) {
      const w = toks[j]!;
      const domain = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(w.n);
      if (used[j] || (!w.cap && !domain && !/\d/.test(w.raw))) break;
      if (ws.length && STOPWORDS.has(w.n) && !w.cap) break;
      ws.push(j);
      if (domain) break;
    }
    if (!ws.length) return;
    const phrase = ws.map((w) => toks[w]!.n).join(" ");
    // A known place or industry right after "at" isn't a company name ("at SaaS companies", "at Logistikunternehmen");
    // a technology's name is ("engineers at Stripe").
    const lx0 = baseLexicon();
    if (lx0.get(phrase).some((e) => e.kind === "place" || e.kind === "industry")) return;
    if (ws.some((w) => lx0.get(toks[w]!.n).some((e) => e.kind === "industry")) && COMPANY_NOUNS.has(toks[ws[ws.length - 1]! + 1]?.n ?? "")) return;
    if (COMPANY_NOUNS.has(toks[ws[ws.length - 1]! + 1]?.n ?? "")) return;
    if (ws.length === 1 && /(firmen|unternehmen|agenturen|betriebe|hersteller|kanzleien|praxen)$/.test(toks[ws[0]!]!.n)) return;
    const value = ws.map((w) => toks[w]!.raw).join(" ");
    used[i] = true;
    place(ws, [{ field: "company", values: [value], labels: [value], confidence: 0.9 }]);
  });

  // 4. Technologies after a cue, lists included ("using Shopify or WooCommerce"), and their negations.
  const techs = techIndex(opts.vocab);
  const techAt = (i: number): { len: number; name: string } | null => {
    for (let len = Math.min(4, toks.length - i); len >= 1; len--) {
      const k = toks.slice(i, i + len).map((x) => x.n).join(" ");
      const name = techs.get(k);
      if (name) return { len, name };
    }
    return null;
  };
  for (let i = 0; i < toks.length; i++) {
    if (used[i]) continue;
    const neg = NOT_CUES.map((c) => c.split(" ")).find((c) => c.every((w, k) => toks[i + k]?.n === w) && !c.some((_, k) => used[i + k]));
    const cue = neg ? neg.length : TECH_CUES.has(toks[i]!.n) ? 1 + (["built", "powered"].includes(toks[i]!.n) && ["on", "with", "by"].includes(toks[i + 1]?.n ?? "") ? 1 : 0) : 0;
    if (!cue) continue;
    let j = i + cue;
    const names: string[] = [];
    const ws: number[] = [];
    while (j < toks.length && !used[j]) {
      const hit = techAt(j);
      if (!hit) break;
      names.push(hit.name);
      for (let k = 0; k < hit.len; k++) ws.push(j + k);
      j += hit.len;
      if (["or", "and", "oder", "und", "ou", "et", "o", "y", "of", "en", "eller", "och"].includes(toks[j]?.n ?? "") && techAt(j + 1)) {
        ws.push(j);
        j++;
      } else break;
    }
    if (!names.length) continue;
    for (let k = i; k < i + cue; k++) ws.unshift(k);
    ws.sort((a, b) => a - b);
    place(ws, [{ field: neg ? "technology_not" : "technology", values: names, labels: names, confidence: 0.95 }]);
    i = j - 1;
  }

  // 5. Known phrases, longest first.
  const lx = baseLexicon();
  const dyn = dynamicIndex(opts.vocab);
  type Hit = { a: number; b: number; entries: Entry[] };
  const hits: Hit[] = [];
  for (let i = 0; i < toks.length; i++) {
    if (used[i]) continue;
    for (let len = Math.min(lx.maxWords, toks.length - i); len >= 1; len--) {
      const ws = Array.from({ length: len }, (_, k) => i + k);
      if (ws.some((w) => used[w])) continue;
      const k = ws.map((w) => toks[w]!.n).join(" ");
      let entries = [...lx.get(k), ...(dyn.get(k) ?? [])].filter((e) => !e.upper || ws.every((w) => toks[w]!.upper));
      if (!entries.length && len === 1 && k.length > 4 && /s$/.test(k)) entries = lx.get(k.replace(/(ies)$/, "y").replace(/(es|s)$/, "")).filter((e) => e.kind === "industry" || e.kind === "dept");
      // "law firms", "nursing homes": the last word singular.
      if (!entries.length && len > 1 && /s$/.test(k)) entries = lx.get(k.replace(/(ies)$/, "y").replace(/(es|s)$/, "")).filter((e) => e.kind === "industry");
      if (!entries.length && len > 1 && /s$/.test(k)) entries = lx.get(k.replace(/s$/, "")).filter((e) => e.kind === "industry");
      // German compounds: "Softwarefirmen", "Logistikunternehmen" (the first part looked up as an industry, the second is its cue).
      if (!entries.length && len === 1) {
        const m = /^(\p{L}{3,}?)(firmen|firma|unternehmen|agenturen|agentur|betriebe|branche|hersteller|handler|dienstleister|kanzleien|praxen)$/u.exec(k);
        const ind = m ? lx.get(m[1]!).filter((e) => e.kind === "industry") : [];
        if (ind.length) entries = ind.map((e) => ({ ...e, conf: 0.9, kind: "industry", compound: true }) as Entry);
      }
      // Size words ("small businesses") carry their range.
      entries = entries.map((e) => (e.kind === "size" ? { ...e, range: sizeWord(k)?.range } : e)) as Entry[];
      if (!entries.length) continue;
      hits.push({ a: i, b: i + len, entries });
      i += len - 1;
      break;
    }
  }

  const prevWord = (a: number) => (a > 0 ? toks[a - 1]!.n : "");
  const nextWord = (b: number) => (b < toks.length ? toks[b]!.n : "");
  const isPeoplePage = page === "find" || page === "people";
  const hitFields = (h: Hit | undefined) => new Set(h?.entries.map((e) => e.field) ?? []);
  for (const [hi, h] of hits.entries()) {
    const ws = Array.from({ length: h.b - h.a }, (_, k) => h.a + k);
    const phrase = ws.map((w) => toks[w]!.n).join(" ");
    const multi = ws.length > 1;
    const before = prevWord(h.a);
    const after = nextWord(h.b);
    const twoBefore = h.a > 1 ? toks[h.a - 2]!.n : "";
    const neighbourFields = new Set([...hitFields(hits[hi - 1]), ...hitFields(hits[hi + 1])]);
    const companyCue = COMPANY_NOUNS.has(after) || (before === "the" && ["industry", "sector", "space"].includes(after)) || COMPANY_NOUNS.has(twoBefore) && PLACE_CUES.has(before);
    const peopleCue = PEOPLE_NOUNS.has(after) || neighbourFields.has("seniority") || ["of", "in"].includes(before) && (hits[hi - 1]?.entries.some((e) => e.field === "seniority") ?? false);
    const placeCue = PLACE_CUES.has(before);
    // "stores", "agencies" on their own are the kind of record, not an industry.
    if (!multi && COMPANY_NOUNS.has(phrase) && h.entries.every((e) => e.kind === "industry")) {
      ws.forEach((w) => (used[w] = true));
      continue;
    }
    type Cand = { chip: PartialChip; conf: number };
    const cands: Cand[] = [];
    for (const e of h.entries) {
      let conf = e.conf;
      switch (e.field) {
        case "industry": {
          if ((e as Entry & { compound?: boolean }).compound) break;
          const generic = !multi && !SECTOR_JARGON.has(phrase) && (GENERIC_INDUSTRY_WORDS.has(phrase) || phrase.length <= 4);
          // A plural naming a kind of business ("hotels", "dentists", "banks"), not a field ("logistics").
          const businesses = !multi && !generic && /s$/.test(phrase);
          const orgCue = ["at", "for", "bei", "chez", "presso", "para", "fur", "pour", "per"].includes(before) || (["of", "de", "von", "di", "van", "do", "da", "des", "del"].includes(before) && (hits[hi - 1]?.entries.some((x) => x.field === "seniority" || x.field === "title") ?? false));
          if (companyCue) conf = 0.93;
          else if (orgCue && !generic) conf = 0.9;
          else if (SECTOR_JARGON.has(phrase)) conf = 0.88;
          else if (businesses && !isPeoplePage) conf = 0.85;
          else if (placeCue && !isPeoplePage) conf = 0.9;
          else if (isPeoplePage && (peopleCue || (placeCue && h.entries.some((x) => x.field === "department")))) conf = 0.3;
          else if (multi) conf = 0.85;
          else conf = generic ? 0.6 : 0.7;
          break;
        }
        case "department":
          if (peopleCue || (placeCue && isPeoplePage)) conf = 0.93;
          else if (companyCue) conf = 0.3;
          else if (h.entries.some((x) => x.field === "industry")) conf = 0.75;
          break;
        case "country":
          if (NAMEISH_COUNTRIES.has(phrase) && !placeCue) conf = 0.6;
          else if (placeCue || e.kind === "demonym" || multi || toks[h.a]!.cap) conf = Math.max(conf, 0.9);
          else conf = 0.85;
          break;
        case "city":
          if (STATE_OR_CITY.has(phrase)) conf = 0.75;
          else if (!toks[h.a]!.cap && !placeCue) conf = 0.4;
          else conf = placeCue ? 0.93 : 0.85;
          break;
        case "state":
          conf = STATE_OR_CITY.has(phrase) ? 0.7 : placeCue || toks[h.a]!.cap ? 0.9 : 0.75;
          break;
        case "technology":
          if (COMMON_WORD_TECH.has(phrase)) conf = toks[h.a]!.cap ? 0.65 : 0.35;
          break;
        case "seniority":
          // "partners" next to a company word is a kind of company ("agency partners"); "senior" before a role is fine.
          if (companyCue && e.kind !== "group") conf = 0.4;
          break;
        case "signal_kind":
          if (phrase === "news" || phrase === "press" || phrase === "ads") conf = 0.75;
          break;
        default:
          break;
      }
      const values = e.values;
      const range = (e as Entry & { range?: Range }).range;
      cands.push({ chip: { field: e.field, values: range ? [] : values, range, labels: e.labels, confidence: conf, source: "rule" }, conf });
    }
    // Readings this page can use; the others make a note and leave the words as keywords.
    const usable = cands.filter((c) => fields.has(c.chip.field)).sort((x, y) => y.conf - x.conf);
    ws.forEach((w) => (used[w] = true));
    if (!usable.length) {
      const best = cands.sort((x, y) => y.conf - x.conf)[0];
      if (best && best.conf >= ASK_AT) unsupported(best.chip.field);
      ws.forEach((w) => keepWords.add(w));
      continue;
    }
    // Same field, several values (an industry spelling shared by two names): one chip.
    const top = usable[0]!;
    const second = usable.find((c) => c.chip.field !== top.chip.field || c.chip.values.join() !== top.chip.values.join());
    if (top.conf >= APPLY_AT && (!second || top.conf - second.conf >= 0.15)) {
      // "logistics companies": the company word belongs to the chip (and isn't asked about as "startups").
      if (top.chip.field === "industry" && COMPANY_NOUNS.has(after) && !used[h.b]) {
        used[h.b] = true;
        ws.push(h.b);
      }
      chips.push(finish({ ...top.chip, confidence: top.conf }, ws));
      continue;
    }
    if (top.conf >= ASK_AT) {
      const options = usable.filter((c) => c.conf >= ASK_AT).slice(0, 3);
      const describe = (c: PartialChip) => `${FIELD_LABEL[c.field].toLowerCase()} = ${c.labels.join(", ")}`;
      const words = textOf(ws);
      const question =
        options.length > 1
          ? `Did you mean ${options.map((o) => describe(o.chip)).join(", or ")}?`
          : `Did you mean ${describe(options[0]!.chip)}, or ${page === "find" || page === "people" ? "the keyword" : "records that mention"} “${words}”?`;
      addAsk(ws, question, options.map((o) => ({ label: `${FIELD_LABEL[o.chip.field]}: ${o.chip.labels.join(", ")}`, chips: [finish({ ...o.chip, confidence: o.conf }, ws)] })));
      continue;
    }
    ws.forEach((w) => keepWords.add(w));
  }

  // "Startups": small or young? Asked.
  toks.forEach((tk, i) => {
    if (used[i] || !["startup", "startups", "start", "scaleups", "scale"].includes(tk.n)) return;
    const ws = tk.n === "start" || tk.n === "scale" ? (toks[i + 1] && /^ups?$/.test(toks[i + 1]!.n) ? [i, i + 1] : []) : [i];
    if (!ws.length) return;
    ws.forEach((w) => (used[w] = true));
    const year = now.getUTCFullYear();
    const small = finish(rangeChip("employees", { max: 50 }, 0.7), ws);
    const young = finish(rangeChip("founded", { min: year - 5 }, 0.7, String), ws);
    const choices = [
      fields.has("employees") ? { label: "Employees: up to 50", chips: [small] } : null,
      fields.has("founded") ? { label: `Founded ${year - 5} or later`, chips: [young] } : null,
    ].filter((c): c is { label: string; chips: Chip[] } => !!c);
    if (choices.length) addAsk(ws, "Did you mean small companies (up to 50 people), or young ones (founded in the last five years)?", choices);
    else ws.forEach((w) => keepWords.add(w));
  });

  // Same field twice ("VPs and directors", "Germany or Austria"): one chip with both.
  const merged: Chip[] = [];
  for (const c of chips) {
    const same = merged.find((m) => m.field === c.field && !m.range && !c.range && m.source === c.source && !["title_like", "company"].includes(m.field) && ["seniority", "department", "country", "state", "city", "industry", "title", "technology", "technology_not", "signal_kind", "topic"].includes(m.field));
    if (same) {
      const values = [...new Set([...same.values, ...c.values])];
      const labels = [...new Set([...same.labels, ...c.labels])];
      Object.assign(same, { values, labels, id: chipId(same.field, values), span: [Math.min(same.span[0], c.span[0]), Math.max(same.span[1], c.span[1])] as [number, number], confidence: Math.min(same.confidence, c.confidence) });
    } else merged.push({ ...c });
  }
  // A later range on the same field wins over an earlier one.
  const final = merged.filter((c, i) => !c.range || !merged.slice(i + 1).some((m) => m.field === c.field && m.range));

  // 6. What's left: the keywords (stopwords and cue words dropped).
  const kept = toks.filter((tk, i) => (!used[i] || keepWords.has(i)) && !(STOPWORDS.has(tk.n) && !keepWords.has(i)));
  const keywords = kept.map((k) => k.raw).join(" ").slice(0, 200);
  // Unknown words on people pages: meaning may know them as titles ("plumbers") or industries.
  if ((fields.has("title_like") || fields.has("industry")) && kept.length && kept.length <= 4) {
    const unknown = kept.filter((k) => !keepWords.has(toks.indexOf(k)) && !k.cap && !/\d/.test(k.raw));
    if (unknown.length && unknown.length === kept.length) {
      meaning.push({ kind: "unknown", text: unknown.map((u) => u.raw).join(" "), span: [unknown[0]!.start, unknown[unknown.length - 1]!.end], summary: unknown.map((u) => u.raw).join(" "), replaces: [] });
    }
  }
  const ms = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
  return { text, page, chips: final, keywords, ambiguities, notes: [...notes], by: ["rule"], meaning, ms: Math.round(ms * 100) / 100 };
}

/** The technologies the parser knows, by normalised name: the common list plus the workspace's own. */
function techIndex(vocab?: DynamicVocab): Map<string, string> {
  const m = new Map<string, string>();
  for (const [k, list] of baseLexicon().map) for (const e of list) if (e.field === "technology") m.set(k, e.values[0]!);
  for (const t of vocab?.technologies ?? []) if (t.trim()) m.set(techKey(t), t.trim());
  return m;
}

/** The workspace's topics and technologies as lexicon entries. */
function dynamicIndex(vocab?: DynamicVocab): Map<string, Entry[]> {
  const m = new Map<string, Entry[]>();
  const add = (k: string, e: Entry) => {
    if (!k) return;
    m.set(k, [...(m.get(k) ?? []), e]);
  };
  for (const t of vocab?.topics ?? []) add(norm(t.name), { field: "topic", values: [t.id], labels: [t.name], conf: 0.9 });
  for (const t of vocab?.technologies ?? []) {
    const k = techKey(t);
    if (!baseLexicon().get(k).length) add(k, { field: "technology", values: [t], labels: [t], conf: COMMON_WORD_TECH.has(k) ? 0.6 : 0.85, kind: "tech" });
  }
  return m;
}

/** "DE" -> "Germany". */
export const countryName = (code: string) => (baseLexicon(), COUNTRY_NAME.get(code) ?? code);

export { DECISION_MAKERS };
