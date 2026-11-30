// Email helpers: role-address classification and work-email pattern guessing.
// Guesses are unverified; the enrichment waterfall verifies them (Reacher)
// before anything is sent.

/** Local parts that belong to a role or team, not a person. */
const GENERIC_LOCAL_PARTS = new Set([
  "info", "hello", "hi", "hey", "contact", "contactus", "sales", "office", "admin", "administrator",
  "support", "help", "helpdesk", "enquiries", "enquiry", "inquiries", "inquiry", "mail", "email",
  "team", "studio", "general", "reception", "frontdesk", "bookings", "booking", "book", "appointments",
  "reservations", "orders", "order", "shop", "store", "accounts", "accounting", "billing", "invoices",
  "finance", "payments", "hr", "jobs", "careers", "recruitment", "press", "media", "pr", "marketing",
  "partners", "partnerships", "business", "service", "services", "customerservice", "customercare",
  "care", "feedback", "privacy", "gdpr", "dpo", "legal", "compliance", "security", "abuse", "webmaster",
  "postmaster", "hostmaster", "noreply", "no-reply", "donotreply", "newsletter", "news", "events",
  "membership", "members", "welcome", "clinic", "practice", "surgery", "dental", "patients", "hallo",
  "kontakt", "bonjour", "ciao", "hola", "director", "management", "manager", "operations",
]);

export function classifyEmail(address: string): "generic" | "personal" {
  const local = address.split("@")[0]!.toLowerCase();
  if (GENERIC_LOCAL_PARTS.has(local)) return "generic";
  const base = local.replace(/[._-]?\d+$/, "").replace(/[._-]+/g, "");
  if (GENERIC_LOCAL_PARTS.has(base)) return "generic";
  // "info.london", "sales-uk", "office2": a role word plus a qualifier.
  const firstToken = local.split(/[._+-]/)[0]!;
  if (GENERIC_LOCAL_PARTS.has(firstToken) && local !== firstToken) return "generic";
  return "personal";
}

/** Lowercase, strip accents and everything but a-z. "José-María" -> "josemaria". */
export function normaliseNamePart(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ß/g, "ss")
    .replace(/[æ]/gi, "ae")
    .replace(/[ø]/gi, "o")
    .replace(/[łŁ]/g, "l")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
}

export type PatternId = "first.last" | "first" | "flast" | "firstl" | "first_last" | "last.first" | "f.last" | "firstlast" | "last" | "first-last" | "lastf" | "fl";

export const PATTERNS: { id: PatternId; build: (f: string, l: string) => string; prior: number }[] = [
  { id: "first.last", build: (f, l) => `${f}.${l}`, prior: 10 },
  { id: "first", build: (f) => f, prior: 9 },
  { id: "flast", build: (f, l) => `${f[0]}${l}`, prior: 8 },
  { id: "firstl", build: (f, l) => `${f}${l[0]}`, prior: 6 },
  { id: "firstlast", build: (f, l) => `${f}${l}`, prior: 5 },
  { id: "f.last", build: (f, l) => `${f[0]}.${l}`, prior: 5 },
  { id: "first_last", build: (f, l) => `${f}_${l}`, prior: 4 },
  { id: "last.first", build: (f, l) => `${l}.${f}`, prior: 3 },
  { id: "last", build: (_f, l) => l, prior: 2 },
  // Rarer: tried only when a mail server answers clearly and the common ones are all refused.
  { id: "first-last", build: (f, l) => `${f}-${l}`, prior: 1.5 },
  { id: "lastf", build: (f, l) => `${l}${f[0]}`, prior: 1.2 },
  { id: "fl", build: (f, l) => `${f[0]}${l[0]}`, prior: 1 },
];

/**
 * Common given names, used only to tell "first", "firstlast", "flast" and
 * "firstl" apart when a known address has no separator.
 */
const COMMON_FIRST_NAMES = new Set(
  (
    "aaron adam adrian aidan alan albert alex alexander alice alison amanda amber amelia amy andrea andrew angela anna " +
    "anne anthony antonio ben benjamin beth bethany bill bob brian bruce carl carla carlos caroline carol catherine charles " +
    "charlie charlotte chloe chris christian christina christine christopher claire clare craig daniel danny david dean " +
    "deborah diana dominic donna dylan ed edward elaine eleanor elena eliza elizabeth ella ellie emily emma eric erin " +
    "ethan eva faisal fiona frank fred gary gavin george georgia grace graham hannah harry hayley heather helen henry holly " +
    "ian isaac isabel isabella jack jackie jacob jake james jamie jane janet jason jay jean jen jennifer jenny jess jessica " +
    "jim joan joanna joe joel john jon jonathan jordan jose joseph josh joshua julia julie justin karen kate katherine kathy " +
    "katie kelly kevin kim laura lauren lee leo liam lily linda lisa liz louise lucas lucy luke maria mark martin mary matt " +
    "matthew megan melissa michael michelle mike mohammed muhammad nancy natalie nathan neil nicholas nick nicola nicole " +
    "noah oliver olivia owen pam patricia patrick paul paula peter phil philip rachel rebecca richard rob robert ross ruth " +
    "ryan sally sam samantha samuel sandra sara sarah scott sean simon sophie stephen steve steven stuart sue susan tom thomas " +
    "tim timothy tina tony victoria will william zoe ahmed ali omar fatima priya raj rahul sanjay wei li juan luis ana sofia"
  ).split(" "),
);

export function shapesFor(local: string): PatternId[] {
  if (/^[a-z]{2,}\.[a-z]{2,}$/.test(local)) return ["first.last", "last.first"];
  if (/^[a-z]\.[a-z]{2,}$/.test(local)) return ["f.last"];
  if (/^[a-z]{2,}_[a-z]{2,}$/.test(local)) return ["first_last"];
  if (/^[a-z]{2,}$/.test(local)) {
    if (COMMON_FIRST_NAMES.has(local)) return ["first"];
    for (let i = local.length - 1; i >= 2; i--) {
      const head = local.slice(0, i);
      if (COMMON_FIRST_NAMES.has(head)) return local.length - i === 1 ? ["firstl"] : ["firstlast"];
    }
    return ["flast", "last"];
  }
  return [];
}

function dotFirstLooksLikeFirstName(local: string): boolean | null {
  const [a, b] = local.split(".") as [string, string];
  if (COMMON_FIRST_NAMES.has(a)) return true;
  if (COMMON_FIRST_NAMES.has(b)) return false;
  return null;
}

/**
 * Guesses work emails for a person at a company domain. If `knownEmails`
 * (addresses already found for the company) show the company's pattern,
 * that pattern is ranked first with high confidence.
 */
export function guessEmails(
  person: { firstName: string; lastName: string },
  domain: string,
  knownEmails: string[] = [],
): { address: string; pattern: string; confidence: "low" | "medium" | "high" }[] {
  const first = normaliseNamePart(person.firstName.split(/\s+/)[0] ?? "");
  const last = normaliseNamePart(person.lastName);
  const host = domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  if (!first || !last || !host.includes(".")) return [];

  // Tally evidence from known personal addresses at the same domain.
  const votes = new Map<PatternId, number>();
  let ambiguous = false;
  for (const raw of knownEmails) {
    const addr = raw.trim().toLowerCase();
    const at = addr.lastIndexOf("@");
    if (at < 1) continue;
    const local = addr.slice(0, at);
    const d = addr.slice(at + 1).replace(/^www\./, "");
    if (d !== host || classifyEmail(addr) === "generic") continue;
    let shapes = shapesFor(local);
    if (shapes.length === 2 && shapes[0] === "first.last") {
      const firstIsName = dotFirstLooksLikeFirstName(local);
      if (firstIsName === true) shapes = ["first.last"];
      else if (firstIsName === false) shapes = ["last.first"];
    }
    if (shapes.length !== 1) ambiguous = true;
    for (const s of shapes) votes.set(s, (votes.get(s) ?? 0) + 1 / shapes.length);
  }

  let best: PatternId | null = null;
  let bestVotes = 0;
  for (const [id, v] of votes) {
    if (v > bestVotes) {
      best = id;
      bestVotes = v;
    }
  }
  const bestIsClear = best !== null && !ambiguous && bestVotes >= 1;

  const ranked = [...PATTERNS].sort((a, b) => {
    const va = votes.get(a.id) ?? 0;
    const vb = votes.get(b.id) ?? 0;
    return vb - va || b.prior - a.prior;
  });

  const known = new Set(knownEmails.map((e) => e.trim().toLowerCase()));
  const seen = new Set<string>();
  const out: { address: string; pattern: string; confidence: "low" | "medium" | "high" }[] = [];
  for (const p of ranked) {
    const address = `${p.build(first, last)}@${host}`;
    if (seen.has(address)) continue;
    seen.add(address);
    let confidence: "low" | "medium" | "high";
    if (known.has(address)) confidence = "high";
    else if (best && p.id === best) confidence = bestIsClear ? "high" : "medium";
    else if (votes.has(p.id)) confidence = "medium";
    else if (best) confidence = "low";
    else confidence = p.id === "first.last" || p.id === "first" ? "medium" : "low";
    out.push({ address, pattern: p.id, confidence });
  }
  // An address we already know for this exact person goes first.
  return out.sort((a, b) => Number(known.has(b.address)) - Number(known.has(a.address)));
}
