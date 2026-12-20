// Reading and writing tables: CSV and pasted text, which column is which field, and turning what people type into values. Pure, so the browser, the web server and Convex say the same.
import { domainOf, type Field, type Kind, type Place, type Value, type Values } from "./index";

export const MOST_ROWS = 50_000, MOST_COLUMNS = 100, MOST_CELL = 5000;
export type Table = { columns: string[]; rows: string[][]; /** The first row holds the names. */ headed: boolean; /** Why it can't be used. */ problem: string | null };

/** Cells of CSV or TSV. Quotes may hold separators and line breaks; a quote that never closes is kept as text. */
export function cells(text: string, separator: string, most = Infinity): string[][] {
  const rows: string[][] = [], end = text.length;
  let row: string[] = [], at = text.charCodeAt(0) === 0xfeff ? 1 : 0, plain = false;
  const ends = (i: number) => i >= end || text[i] === separator || text[i] === "\n" || text[i] === "\r";
  while (at < end && rows.length < most) {
    let cell = "", quoted = false;
    if (text[at] === '"' && !plain) {
      let from = at + 1, i = text.indexOf('"', from);
      for (; i >= 0; i = text.indexOf('"', i)) { if (text[i + 1] === '"') { cell += text.slice(from, i + 1); from = i += 2; } else if (ends(i + 1)) break; else i++; }
      if (i >= 0) { cell += text.slice(from, i); at = i + 1; quoted = true; } else { plain = true; cell = ""; }
    }
    if (!quoted) { let i = at; while (!ends(i)) i++; cell = text.slice(at, i); at = i; }
    row.push(cell);
    if (at < end && text[at] === separator) { at++; if (at < end) continue; row.push(""); }
    if (text[at] === "\r" && text[at + 1] === "\n") at++;
    at++; rows.push(row); row = [];
  }
  return rows;
}
/** The separator that splits the first lines most evenly. */
export function separatorOf(text: string): string {
  const said = /^\uFEFF?sep=(.)\r?\n/i.exec(text)?.[1];
  if (said) return said;
  const head = text.slice(0, 50_000);
  let best = ",", most = 0.9;
  for (const s of [",", ";", "\t", "|"]) {
    const rows = cells(head, s, 20).filter((r) => r.some((c) => c.trim())), wide = rows[0]?.length ?? 0, score = wide < 2 ? 0 : wide * (rows.filter((r) => r.length === wide).length / rows.length);
    if (score > most) { best = s; most = score; }
  }
  return best;
}
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/, isEmail = (s: string) => s.length <= 254 && EMAIL.test(s);
const aNumber = (s: string) => /^[\d\s.,+()-]+$/.test(s) && /\d/.test(s);

/** Text from a file or a paste, as columns and rows. Empty rows are left out. */
export function table(text: string): Table { return tableOf(cells(text.replace(/^\uFEFF?sep=.\r?\n/i, ""), separatorOf(text), MOST_ROWS * 2)); }
/** The same for cells someone else read, such as an Excel sheet. `headed` overrules the guess. */
export function tableOf(all: string[][], headed?: boolean): Table {
  const rows = all.map((r) => r.map((c) => c.trim())).filter((r) => r.some(Boolean)), first = rows[0] ?? [];
  const wide = rows.reduce((n, r) => { let i = r.length; while (i > n && !r[i - 1]) i--; return Math.max(n, i); }, 0), names = headed ?? !first.some((c) => isEmail(c) || aNumber(c) || /^https?:/i.test(c));
  const columns = Array.from({ length: wide }, (_, i) => ((names && first[i]) || `Column ${i + 1}`).slice(0, 200)), body = (names ? rows.slice(1) : rows).map((r) => Array.from({ length: wide }, (_, i) => r[i] ?? ""));
  const problem = !body.length ? "There are no rows in it." : wide > MOST_COLUMNS ? `It has ${wide} columns. Use ${MOST_COLUMNS} or fewer.` : body.length > MOST_ROWS ? `It has more than ${MOST_ROWS.toLocaleString("en")} rows. Split it into smaller files.` : null;
  return { columns, rows: problem ? [] : body, headed: names, problem };
}

/** Where a Google Sheets link's first or chosen sheet can be read as CSV, or null for any other address. */
export function sheetUrl(link: string): string | null {
  let u: URL;
  try { u = new URL(link.trim()); } catch { return null; }
  if (u.protocol !== "https:" || u.host !== "docs.google.com" || u.username || u.password) return null;
  const open = /^\/spreadsheets\/(?:u\/\d+\/)?d\/e\/([\w-]{10,200})(?:\/|$)/.exec(u.pathname)?.[1], id = /^\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{10,200})(?:\/|$)/.exec(u.pathname)?.[1], gid = /[#&?]gid=(\d{1,20})/.exec(u.hash)?.[1] ?? /^\d{1,20}$/.exec(u.searchParams.get("gid") ?? "")?.[0];
  return open ? `https://docs.google.com/spreadsheets/d/e/${open}/pub?output=csv${gid ? `&gid=${gid}&single=true` : ""}` : id ? `https://docs.google.com/spreadsheets/d/${id}/export?format=csv${gid ? `&gid=${gid}` : ""}` : null;
}

/** One CSV cell. A spreadsheet would run text that begins with = + - or @, so those get a ' in front. `proper` takes it off again. */
export const cell = (s: string) => { const t = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return /[",;\t\r\n]/.test(t) || t !== t.trim() ? `"${t.replace(/"/g, '""')}"` : t; };
export const csv = (rows: string[][]) => rows.map((r) => `${r.map(cell).join(",")}\r\n`).join("");
/** A value as text for a file. `names` holds the team's people by id. */
export function textOf(f: Field, v: Value | undefined, names: Record<string, string> = {}): string {
  if (v === null || v === undefined) return "";
  const label = (x: string) => f.choices?.find((c) => c.value === x)?.label ?? x;
  if (Array.isArray(v)) return v.map(label).join("; ");
  if (typeof v === "object") return "amount" in v ? `${v.amount} ${v.currency}` : "title" in v ? v.title : [v.street, v.city, v.state, v.postcode, v.country].filter(Boolean).join(", ");
  return f.type === "yes" ? (v ? "Yes" : "No") : f.type === "member" ? (names[String(v)] ?? "") : label(String(v));
}

// Values

export type Person = { id: string; name: string; email: string };
export type Reading = { /** 3/4 is 3 April. */ dayFirst?: boolean; currency?: string; /** Who may be an owner. */ people?: Person[] };
const SIGNS: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP", "¥": "JPY", "₹": "INR", "৳": "BDT" };
function numberOf(text: string): number | null {
  let s = text.replace(/[\s\u00a0'’]/g, "");
  const comma = s.lastIndexOf(","), dot = s.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) s = comma > dot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (comma >= 0) s = /^[+-]?\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
  else if (/^[+-]?\d{1,3}(\.\d{3}){2,}$/.test(s)) s = s.replace(/\./g, "");
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(s) && Number.isFinite(Number(s)) && Math.abs(Number(s)) < 1e13 ? Number(s) : null;
}
const real = (y: number, m: number, d: number) => { const t = new Date(Date.UTC(y, m - 1, d)); return y > 999 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null; };
function dayOf(s: string, dayFirst: boolean): string | null {
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[T ])/.exec(s);
  if (iso) return real(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const loose = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4}|\d{2})(?:$|[ ,])/.exec(s);
  if (loose) { const [a, b] = [Number(loose[1]), Number(loose[2])], y = Number(loose[3]) + (loose[3]!.length === 2 ? 2000 : 0); return a > 12 || (dayFirst && b <= 12) ? real(y, b, a) : real(y, a, b); }
  const t = /[a-z]{3}/i.test(s) && /\d{4}/.test(s) ? Date.parse(`${s} UTC`) : Number.NaN;
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
}
/** Whether dates such as 3/4/2026 begin with the day. Null when the column can't tell. */
export function dayFirstIn(samples: string[]): boolean | null {
  for (const s of samples) { const m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ]\d{2,4}/.exec(s.trim()); if (m && Number(m[1]) > 12) return true; if (m && Number(m[2]) > 12) return false; }
  return null;
}
const phoneOf = (s: string) => { const t = s.replace(/(ext\.?|x|#).*$/i, "").replace(/\(0\)/g, ""), d = t.replace(/\D/g, ""); return /^[+\d\s().\-/]+$/.test(t.trim()) && d.length >= 5 && d.length <= 15 ? (/^\s*\+/.test(t) ? `+${d}` : d.startsWith("00") ? `+${d.slice(2)}` : d) : null; };
const YES = new Set(["yes", "true", "1", "y", "x", "✓", "on", "ja", "oui", "si", "sí"]), NO = new Set(["no", "false", "0", "n", "off", "nein", "non"]);

/** Checks one value for a field, from a cell or from a screen. Answers the value to write, or what is wrong with it in words. */
export function proper(f: Field, raw: unknown, o: Reading = {}): { value: Value } | { problem: string } {
  const bad = (what: string) => ({ problem: `“${String(typeof raw === "object" ? JSON.stringify(raw) : raw).slice(0, 60)}” isn’t ${what}.` }), list = Array.isArray(raw);
  if (raw === null || raw === undefined || raw === "" || (list && !raw.length)) return { value: f.type === "emails" || f.type === "phones" || f.type === "choices" ? [] : f.type === "yes" ? false : null };
  if (typeof raw === "object" && !list && !["money", "place", "record"].includes(f.type)) return bad("a value for this field");
  const s = list ? "" : String(raw).trim().replace(/^'(?=[=+\-@])/, "");
  if (s.length > (f.type === "long" ? 60_000 : MOST_CELL)) return { problem: "The text is too long." };
  const parts = list ? raw.map((x) => String(x).trim()).filter(Boolean) : s.split(/[;,|\n]/).map((x) => x.trim()).filter(Boolean);
  if (parts.length > 100) return { problem: "That’s too many values." };
  switch (f.type) {
    case "emails": {
      const read = (p: string) => (list ? [p] : (/<([^<>]+)>/.exec(p)?.[1] ?? p).split(/\s+/)).map((e) => e.replace(/^mailto:/i, "").toLowerCase()), wrong = parts.find((p) => !read(p).every(isEmail));
      return wrong !== undefined ? { problem: `“${wrong.slice(0, 60)}” isn’t an email address.` } : { value: [...new Set(parts.flatMap(read))] };
    }
    case "phones": { const all = parts.map(phoneOf), wrong = all.indexOf(null); return wrong >= 0 ? { problem: `“${parts[wrong]!.slice(0, 60)}” isn’t a phone number.` } : { value: [...new Set(all as string[])] }; }
    case "number": { const n = typeof raw === "number" ? (Number.isFinite(raw) ? raw : null) : numberOf(s); return n === null ? bad("a number") : { value: n }; }
    case "rating": { const n = Number(s); return Number.isInteger(n) && n >= 1 && n <= 5 ? { value: n } : bad("a number from 1 to 5"); }
    case "money": {
      const m = typeof raw === "object" ? (raw as { amount?: unknown; currency?: unknown }) : null, sign = Object.keys(SIGNS).find((x) => s.includes(x)), code = /\b[A-Za-z]{3}\b/.exec(s)?.[0].toUpperCase();
      const amount = m ? (typeof m.amount === "number" && Number.isFinite(m.amount) ? m.amount : null) : numberOf(s.replace(/[A-Za-z$€£¥₹৳]/g, "")), currency = m ? String(m.currency ?? "") : (code ?? (sign ? SIGNS[sign]! : (o.currency ?? "USD")));
      return amount === null || Math.abs(amount) >= 1e12 || !/^[A-Z]{3}$/.test(currency) ? bad("an amount of money") : { value: { amount, currency } };
    }
    case "date": { const d = dayOf(s, o.dayFirst ?? false); return d ? { value: d } : bad("a date"); }
    case "time": { const d = dayOf(s, o.dayFirst ?? false), exact = /^\d{4}-\d{2}-\d{2}T/.test(s) ? Date.parse(s) : Number.NaN; return Number.isFinite(exact) ? { value: new Date(exact).toISOString() } : d ? { value: `${d}T00:00:00.000Z` } : bad("a date"); }
    case "yes": { const t = s.toLowerCase(); return typeof raw === "boolean" ? { value: raw } : YES.has(t) ? { value: true } : NO.has(t) ? { value: false } : bad("yes or no"); }
    case "choice": case "choices": {
      const find = (x: string) => f.choices?.find((c) => c.value === x || c.label.toLowerCase() === x.toLowerCase())?.value, all = f.type === "choice" ? [list ? String(raw[0]) : s] : parts, found = all.map(find), wrong = found.indexOf(undefined);
      return wrong >= 0 ? { problem: `“${all[wrong]!.slice(0, 60)}” isn’t one of the choices of ${f.label}.` } : { value: f.type === "choice" ? found[0]! : [...new Set(found as string[])] };
    }
    case "link": { const u = /^[a-z][a-z\d+.-]*:(?!\d)/i.test(s) && !/^https?:\/\//i.test(s) ? "" : s, d = domainOf(u); return d.includes(".") && !/\s/.test(u) ? { value: /^https?:/i.test(u) ? u : `https://${u}` } : bad("a web address"); }
    case "place": {
      const p = typeof raw === "object" ? (raw as Partial<Place>) : { street: s }, part = (x: unknown) => String(x ?? "").slice(0, 500), v: Place = { street: part(p.street), city: part(p.city), state: part(p.state), postcode: part(p.postcode), country: part(p.country) };
      return { value: Object.values(v).some(Boolean) ? v : null };
    }
    case "record": { const id = typeof raw === "object" ? String((raw as { id?: unknown }).id ?? "") : s; return /^[\w-]{1,64}$/.test(id) ? { value: id } : bad("a record"); }
    case "member": { const t = s.toLowerCase(), hits = (o.people ?? []).filter((p) => p.id === s || p.email.toLowerCase() === t || p.name.toLowerCase() === t); return hits.length === 1 ? { value: hits[0]!.id } : { problem: `“${s.slice(0, 60)}” isn’t someone in the team.` }; }
    default: return { value: s };
  }
}

// Matching columns

export type Target = { key: string; label: string; /** May take several columns. */ many?: boolean };
const PLACE = ["street", "city", "state", "postcode", "country"] as const, PLACES = { street: "Street", city: "City", state: "State or region", postcode: "Postcode", country: "Country" };
/** Where a column can go. Besides the fields: a whole name, the company's website, and the parts of an address. */
export function targets(kind: Kind, fields: Field[]): Target[] {
  return fields.filter((f) => !f.fixed && (f.type !== "record" || f.key === "company")).flatMap((f): Target[] => [
    ...(kind === "person" && f.key === "firstName" ? [{ key: "name", label: "Full name" }] : []),
    { key: f.key, label: f.key === "company" ? "Company name" : f.label, ...(f.type === "emails" || f.type === "phones" ? { many: true } : {}) },
    ...(kind === "person" && f.key === "company" ? [{ key: "companyWebsite", label: "Company website" }] : []),
    ...(f.type === "place" ? PLACE.map((p) => ({ key: `${f.key}.${p}`, label: `${f.label}: ${PLACES[p].toLowerCase()}` })) : []),
  ]);
}
const plain = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/ \d+$/, "").trim();
const spell = (o: Record<string, string>) => new Map(Object.entries(o).flatMap(([key, names]) => names.split(",").map((n) => [plain(n), key] as const)));
const BOTH = { owner: "owner,contact owner,account owner,lead owner,record owner,sales rep,assigned to", linkedin: "linkedin,linkedin url,linkedin profile,person linkedin url,company linkedin url,linkedin link", "address.city": "city,town,stadt,ville,ciudad,location city", "address.state": "state,region,province,county,state region,bundesland", "address.postcode": "postcode,postal code,zip,zip code,plz,code postal,codigo postal", "address.country": "country,land,pays,pais,country region", "address.street": "street,street address,address line,address line 1,address 1,strasse,rue,calle", address: "address,full address,mailing address,adresse,direccion" };
const SAID: Partial<Record<Kind, Map<string, string>>> = {
  person: spell({
    ...BOTH, firstName: "first name,firstname,first,given name,givenname,forename,fname,vorname,prenom,nombre,nome", lastName: "last name,lastname,last,surname,family name,familyname,lname,nachname,nom de famille,apellido,apellidos,cognome", name: "name,full name,fullname,contact,contact name,person,person name,lead name,customer name,display name",
    emails: "email,e-mail,mail,email address,e-mail address,email addresses,work email,business email,personal email,primary email,secondary email,other email,contact email,courriel,correo,correo electronico", phones: "phone,phone number,telephone,tel,mobile,mobile phone,mobile number,cell,cell phone,work phone,direct phone,corporate phone,home phone,whatsapp,telefon,telefono,handy,phone numbers",
    jobTitle: "job title,title,role,position,job,job role,designation,occupation,berufsbezeichnung,poste,cargo", company: "company,org,company name,organization,organisation,organization name,organisation name,employer,account,account name,business,business name,firma,unternehmen,entreprise,societe,empresa", companyWebsite: "website,company website,web site,url,site,domain,company domain,company url,homepage,webseite,email domain",
  }),
  company: spell({ ...BOTH, name: "name,company,org,company name,organization,organisation,organization name,organisation name,account,account name,business,business name,firma,unternehmen,entreprise,empresa", website: "website,web site,url,site,domain,domain name,company website,company domain,company url,homepage,web,webseite", revenue: "revenue,annual revenue,yearly revenue,turnover,annual turnover,umsatz,chiffre d affaires" }),
};
const FITS: Record<string, (s: string) => boolean> = {
  emails: (s) => s.split(/[;,\s]+/).some((x) => isEmail(x.replace(/[<>]/g, ""))), linkedin: (s) => /linkedin\.com\//i.test(s),
  phones: (s) => phoneOf(s.split(/[;,|]/)[0]!) !== null && s.replace(/\D/g, "").length >= 8 && (/[+()\s-]/.test(s) || s.replace(/\D/g, "").length >= 10) && dayOf(s, true) === null, website: (s) => /^(https?:\/\/|www\.)\S+\.\S+$/i.test(s) || /^[a-z\d-]+(\.[a-z\d-]+)*\.(com|net|org|io|co|app|dev|ai|eu|de|uk|fr|test)$/i.test(s),
};
/** The most likely field for each column: by its name in several spellings, then by what is in it. `samples` are the first rows. */
export function match(kind: Kind, fields: Field[], columns: string[], samples: string[][]): (string | null)[] {
  const to = targets(kind, fields), out: (string | null)[] = columns.map(() => null), used = new Set<string>();
  const free = (key: string) => { const t = to.find((x) => x.key === key); return Boolean(t && (t.many || !used.has(key))); }, take = (i: number, key: string) => { out[i] = key; used.add(key); };
  const share = (i: number, fits: (s: string) => boolean) => { const all = samples.map((r) => r[i]?.trim() ?? "").filter(Boolean); return all.length ? all.filter(fits).length / all.length : null; };
  // The team's own fields first by their exact name, so a field called "Role" isn't taken for the job title.
  columns.forEach((c, i) => { const t = plain(c) && to.find((x) => plain(x.label) === plain(c) && fields.some((f) => f.key === x.key && f.custom)); if (t && free(t.key)) take(i, t.key); });
  columns.forEach((c, i) => {
    const key = out[i] === null ? (SAID[kind]?.get(plain(c)) ?? to.find((x) => plain(x.label) === plain(c))?.key) : undefined, fits = FITS[key === "companyWebsite" ? "website" : (key ?? "")];
    // A column called "Email" that holds yes and no isn't an address.
    if (key && free(key) && !(fits && (share(i, fits) ?? 1) < 0.3)) take(i, key);
  });
  columns.forEach((_, i) => { if (out[i] === null) for (const what of ["emails", "linkedin", "phones", "website"] as const) { const key = what === "website" && kind === "person" ? "companyWebsite" : what; if ((share(i, FITS[what]!) ?? 0) >= 0.6 && free(key) && !((what === "phones" || what === "emails") && used.has(what) && !/mail|phone|mobile|tel/i.test(columns[i]!))) { take(i, key); break; } } });
  // A first and last name say more than a whole one.
  if (used.has("name") && used.has("firstName") && used.has("lastName")) out[out.indexOf("name")] = null;
  return out;
}

export type Row = { values: Values; /** The company it belongs to, to find or make. */ company: { name: string; website: string | null } | null; /** Why it can't be used. */ problem: string | null; /** The same for two rows about the same one. */ key: string };
/** One row as values. Anything that can't be read makes the whole row unusable and says which column, so nothing is lost unseen. */
export function rowOf(kind: "person" | "company", fields: Field[], matching: (string | null)[], columns: string[], row: string[], o: Reading = {}): Row {
  const values: Values = {}, extra: Record<string, string> = {}, problems: string[] = [];
  matching.forEach((key, i) => {
    const s = (row[i] ?? "").trim();
    if (!key || !s) return;
    const f = fields.find((x) => x.key === key), [base, part] = key.split("."), wrong = (p: string) => { problems.push(`${columns[i] ?? `Column ${i + 1}`}: ${p}`); };
    if (s.length > MOST_CELL) return wrong("The text is too long.");
    if (key === "name" && kind === "person") { const t = s.replace(/\s+/g, " "), comma = /^([^,]+), ?([^,]+)$/.exec(t), cut = t.lastIndexOf(" "); values.firstName ??= comma ? comma[2]! : cut < 0 ? t : t.slice(0, cut); if (comma || cut >= 0) values.lastName ??= comma ? comma[1]! : t.slice(cut + 1); return; }
    if (part) { if (PLACE.includes(part as "city")) values[base!] = { ...({ street: "", city: "", state: "", postcode: "", country: "" } satisfies Place), ...(values[base!] as Place | undefined), [part]: s.slice(0, 500) }; return; }
    if (key === "company" || key === "companyWebsite") { extra[key] = s; return; }
    const r = f ? proper(f, s, o) : { problem: "That field isn’t there any more." };
    if ("problem" in r) return wrong(r.problem);
    if (f!.type === "place" && values[key]) values[key] = { ...(r.value as Place), ...Object.fromEntries(Object.entries(values[key] as Place).filter(([, x]) => x)) };
    else values[key] = Array.isArray(r.value) && Array.isArray(values[key]) ? [...new Set([...(values[key] as string[]), ...r.value])] : r.value;
  });
  const site = extra.companyWebsite ? domainOf(extra.companyWebsite.replace(/^@/, "")) : "", mails = (values.emails as string[] | undefined) ?? [];
  if (extra.companyWebsite && !site.includes(".")) problems.push(`Company website: “${extra.companyWebsite.slice(0, 60)}” isn’t a web address.`);
  const company = extra.company || site ? { name: (extra.company || site).slice(0, 500), website: site ? `https://${site}` : null } : null;
  if (kind === "company" && !values.name && values.website) values.name = domainOf(String(values.website));
  const name = kind === "company" ? String(values.name ?? "") : [values.firstName, values.lastName].filter(Boolean).join(" ");
  if (!problems.length && !name && !mails.length) problems.push(kind === "company" ? "There’s no name or website." : "There’s no name or email address.");
  const host = kind === "company" && values.website ? domainOf(String(values.website)) : "";
  return { values, company, problem: problems.join(" ").slice(0, 500) || null, key: (mails[0] ?? (host ? `site ${host}` : ["name", name, company?.name ?? "", ((values.phones as string[]) ?? [])[0] ?? ""].join("|"))).toLowerCase().slice(0, 400) };
}
