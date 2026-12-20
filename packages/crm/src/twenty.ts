// climbOS's client for Twenty's API. Twenty itself runs unchanged on its own server; nothing here is copied from it.
import { CrmError, type Choice, type Crm, type Field, type FieldType, type Filter, type Item, type Kind, type Money, type New, type Place, type Ref, type Rule, type Sort, type Value, type Values } from "./index";

type Json = Record<string, any>;
type Known = { key: string; type: FieldType; label: string; to?: Kind };
const ONE: Record<Kind, string> = { person: "Person", company: "Company", deal: "Opportunity", task: "Task", note: "Note" }, MANY: Record<Kind, string> = { person: "People", company: "Companies", deal: "Opportunities", task: "Tasks", note: "Notes" };
const low = (s: string) => s[0]!.toLowerCase() + s.slice(1), OWNER = "climbosOwner";
/** Twenty's own fields, by their name there. Its members aren't climbOS's, so the owner is a field of our own. */
const KNOWN: Record<Kind, Record<string, Known>> = {
  person: { name: { key: "name", type: "text", label: "Name" }, emails: { key: "emails", type: "emails", label: "Email" }, phones: { key: "phones", type: "phones", label: "Phone" }, jobTitle: { key: "jobTitle", type: "text", label: "Job title" }, company: { key: "company", type: "record", label: "Company", to: "company" }, linkedinLink: { key: "linkedin", type: "link", label: "LinkedIn" } },
  company: { name: { key: "name", type: "text", label: "Name" }, domainName: { key: "website", type: "link", label: "Website" }, address: { key: "address", type: "place", label: "Address" }, annualRevenue: { key: "revenue", type: "money", label: "Yearly revenue" }, linkedinLink: { key: "linkedin", type: "link", label: "LinkedIn" } },
  deal: { name: { key: "name", type: "text", label: "Name" }, stage: { key: "stage", type: "choice", label: "Stage" }, amount: { key: "amount", type: "money", label: "Amount" }, closeDate: { key: "closeDate", type: "date", label: "Close date" }, company: { key: "company", type: "record", label: "Company", to: "company" }, pointOfContact: { key: "person", type: "record", label: "Person", to: "person" } },
  task: { title: { key: "title", type: "text", label: "Title" }, status: { key: "status", type: "choice", label: "Status" }, dueAt: { key: "due", type: "time", label: "Due" }, bodyV2: { key: "body", type: "long", label: "Details" } },
  note: { title: { key: "title", type: "text", label: "Title" }, bodyV2: { key: "body", type: "long", label: "Text" } },
};
/** Fields Twenty keeps for itself or for features climbOS does its own way. */
const HIDDEN = new Set(["id", "position", "searchVector", "createdBy", "updatedBy", "deletedAt", "avatarUrl", "avatarFile", "assignee", "owner", "accountOwner"]);
const TYPES: Record<string, FieldType> = { TEXT: "text", NUMBER: "number", NUMERIC: "number", CURRENCY: "money", DATE: "date", DATE_TIME: "time", BOOLEAN: "yes", SELECT: "choice", MULTI_SELECT: "choices", EMAILS: "emails", PHONES: "phones", LINKS: "link", ADDRESS: "place", RATING: "rating", RICH_TEXT: "long", FULL_NAME: "text" };
const MAKE: Partial<Record<FieldType, string>> = { text: "TEXT", long: "TEXT", number: "NUMBER", money: "CURRENCY", date: "DATE", time: "DATE_TIME", yes: "BOOLEAN", choice: "SELECT", choices: "MULTI_SELECT", emails: "EMAILS", phones: "PHONES", link: "LINKS", place: "ADDRESS", rating: "RATING" };
type Mapped = Field & { name: string; raw: string };
const PART: Partial<Record<string, string>> = {
  FULL_NAME: "firstName lastName", CURRENCY: "amountMicros currencyCode", EMAILS: "primaryEmail additionalEmails", PHONES: "primaryPhoneNumber primaryPhoneCallingCode additionalPhones", LINKS: "primaryLinkUrl", RICH_TEXT: "markdown",
  ADDRESS: "addressStreet1 addressStreet2 addressCity addressState addressPostcode addressCountry",
};
const titled = (kind: Kind) => kind === "person" ? "id name{firstName lastName} emails{primaryEmail}" : kind === "task" || kind === "note" ? "id title" : "id name";
const EMPTY: Record<Kind, string> = { person: "No name", company: "No name", deal: "Untitled deal", task: "Untitled task", note: "Untitled note" };
const title = (kind: Kind, n: Json): string => (kind === "person" ? [n.name?.firstName, n.name?.lastName].filter(Boolean).join(" ") || n.emails?.primaryEmail : kind === "task" || kind === "note" ? n.title : n.name) || EMPTY[kind];
const some = (...f: Json[]) => ({ or: f }), every = (...f: Json[]) => ({ and: f });
const like = (v: unknown) => `%${String(v ?? "").replace(/[\\%_]/g, "\\$&")}%`;
const cents = (n: number) => Math.round(n * 1_000_000);

export function twenty(base: string, key: string): Crm {
  const root = base.replace(/\/+$/, "");
  async function ask(path: "graphql" | "metadata", query: string, variables: Json = {}, again = 3): Promise<Json> {
    let r: Response;
    try { r = await fetch(`${root}/${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ query, variables }), redirect: "manual", signal: AbortSignal.timeout(30_000) }); }
    catch { throw new CrmError("offline", "The CRM didn’t answer. Try again in a minute."); }
    const b = (await r.json().catch(() => null)) as Json | null, e = b?.errors?.[0] as Json | undefined, said = String(e?.message ?? ""), code = String(e?.extensions?.code ?? "");
    const busy = r.status === 429 || code === "RATE_LIMITED" || /rate limit|limit reached|too many requests/i.test(said); // a limit can also come with status 200
    if ((busy || r.status === 502 || r.status === 503) && again) { await new Promise((ok) => setTimeout(ok, 1500 * (4 - again))); return ask(path, query, variables, again - 1); }
    if (busy || (!b && r.status >= 500)) throw new CrmError("offline", "The CRM is busy. Try again in a minute.");
    if (r.status === 401 || r.status === 403 || code === "UNAUTHENTICATED" || code === "FORBIDDEN") throw new CrmError("refused", "The CRM refused climbOS’s key. An admin can connect it again in Settings.");
    if (!b) throw new CrmError("server", "The address answered, but it isn’t a Twenty server.");
    if (e) {
      if (/duplicate entry/i.test(said)) throw new CrmError("duplicate", "That record already exists. Emails and websites can belong to one record only.");
      if (code === "NOT_FOUND" || /not found/i.test(said)) throw new CrmError("not_found", "That record isn’t there any more.");
      if (code === "BAD_USER_INPUT" || code === "GRAPHQL_VALIDATION_FAILED") throw new CrmError("invalid", String(e.extensions?.userFriendlyMessage ?? "The CRM didn’t accept that value."));
      throw new CrmError("server", "The CRM had a problem with that.");
    }
    return b.data as Json;
  }

  let seen: Promise<Record<Kind, { id: string; fields: Mapped[] }>> | null = null;
  const schema = () => (seen ??= read().catch((e) => { seen = null; throw e; }));
  async function read() {
    const d = await ask("metadata", "{objects(paging:{first:200}){edges{node{id nameSingular fieldsList{id name label type isActive isSystem options createdAt relation{type targetObjectMetadata{nameSingular}}}}}}}");
    const out = {} as Record<Kind, { id: string; fields: Mapped[] }>;
    for (const kind of Object.keys(ONE) as Kind[]) {
      const o = (d.objects.edges as Json[]).map((e) => e.node as Json).find((n) => n.nameSingular === low(ONE[kind]));
      if (!o) throw new CrmError("server", `This Twenty has no ${kind}s.`);
      const known = KNOWN[kind], order = Object.keys(known), fields: Mapped[] = [];
      const list = (o.fieldsList as Json[]).filter((f) => f.isActive !== false && !HIDDEN.has(f.name) && f.type !== "RELATION" && TYPES[f.type] || known[f.name]).sort((a, b) => (order.indexOf(a.name) + 1 || 99) - (order.indexOf(b.name) + 1 || 99) || String(a.createdAt).localeCompare(String(b.createdAt)) || a.name.localeCompare(b.name));
      for (const f of list) {
        if (f.name === "createdAt" || f.name === "updatedAt") continue;
        const k = known[f.name], choices = (f.options as Json[] | null)?.map((c): Choice => ({ value: c.value, label: c.label, color: c.color })), same = { id: f.id as string, name: f.name as string, raw: f.type as string, custom: !k && f.name !== OWNER };
        if (f.type === "FULL_NAME" && k) { fields.push({ ...same, key: "firstName", label: "First name", type: "text" }, { ...same, key: "lastName", label: "Last name", type: "text" }); continue; }
        if (f.name === OWNER) { fields.push({ ...same, key: "owner", label: "Owner", type: "member" }); continue; }
        fields.push({ ...same, key: k?.key ?? f.name, label: k?.label ?? f.label, type: k?.type ?? TYPES[f.type]!, ...(f.type === "RATING" ? {} : choices ? { choices } : {}), ...(k?.to ? { to: k.to } : {}) });
      }
      for (const name of ["createdAt", "updatedAt"]) fields.push({ id: name, name, raw: "DATE_TIME", key: name, label: name === "createdAt" ? "Added" : "Last changed", type: "time", custom: false, fixed: true });
      out[kind] = { id: o.id, fields };
    }
    return out;
  }
  const fieldOf = async (kind: Kind, key: string) => (await schema())[kind].fields.find((f) => f.key === key) ?? fail(key);
  const fail = (key: string): never => { throw new CrmError("invalid", `There’s no field called ${key}.`); };

  const about = (kind: Kind) => kind === "task" || kind === "note" ? ` ${kind}Targets(first:20){edges{node{targetPerson{${titled("person")}} targetCompany{${titled("company")}} targetOpportunity{${titled("deal")}}}}}` : "";
  const picked = (kind: Kind, fields: Mapped[]) => `id createdAt updatedAt deletedAt ${[...new Set(fields.filter((f) => !f.fixed).map((f) => f.to ? `${f.name}{${titled(f.to)}}` : PART[f.raw] ? `${f.name}{${PART[f.raw]}}` : f.name))].join(" ")}${about(kind)}`;
  const ref = (kind: Kind, n: Json | null): Ref | null => n ? { kind, id: n.id, title: title(kind, n) } : null;
  function valueOf(f: Mapped, n: Json): Value {
    const v = n[f.name];
    if (v === null || v === undefined) return f.type === "emails" || f.type === "phones" || f.type === "choices" ? [] : f.type === "yes" ? false : null;
    if (f.to) return ref(f.to, v);
    switch (f.raw) {
      case "FULL_NAME": return v[f.key] || null;
      case "CURRENCY": return v.amountMicros === null || v.amountMicros === undefined ? null : ({ amount: Number(v.amountMicros) / 1_000_000, currency: v.currencyCode || "USD" } satisfies Money);
      case "EMAILS": return [v.primaryEmail, ...(v.additionalEmails ?? [])].filter(Boolean);
      case "PHONES": return [v.primaryPhoneNumber ? `${v.primaryPhoneCallingCode ?? ""}${v.primaryPhoneNumber}` : "", ...((v.additionalPhones ?? []) as Json[]).map((p) => `${p.callingCode ?? ""}${p.number}`)].filter(Boolean);
      case "LINKS": return v.primaryLinkUrl || null;
      case "RICH_TEXT": return v.markdown || null;
      case "RATING": return Number(String(v).replace("RATING_", "")) || null;
      case "ADDRESS": { const p: Place = { street: [v.addressStreet1, v.addressStreet2].filter(Boolean).join(", "), city: v.addressCity ?? "", state: v.addressState ?? "", postcode: v.addressPostcode ?? "", country: v.addressCountry ?? "" }; return Object.values(p).some(Boolean) ? p : null; }
      default: return f.type === "date" ? String(v).slice(0, 10) : v === "" ? null : f.raw === "NUMERIC" ? Number(v) : v;
    }
  }
  const item = (kind: Kind, fields: Mapped[], n: Json): Item => ({
    id: n.id, kind, title: title(kind, n), values: Object.fromEntries(fields.map((f) => [f.key, valueOf(f, n)])), createdAt: Date.parse(n.createdAt), updatedAt: Date.parse(n.updatedAt), deletedAt: n.deletedAt ? Date.parse(n.deletedAt) : null,
    about: ((n[`${kind}Targets`]?.edges ?? []) as Json[]).map((e) => ref("person", e.node.targetPerson) ?? ref("company", e.node.targetCompany) ?? ref("deal", e.node.targetOpportunity)).filter((r) => r !== null),
  });
  /** Values in climbOS's words to what Twenty takes. Fixed fields are skipped. */
  function written(fields: Mapped[], values: Values): Json {
    const d: Json = {};
    for (const [k, v] of Object.entries(values)) {
      const f = fields.find((x) => x.key === k) ?? fail(k);
      if (f.fixed) continue;
      const list = Array.isArray(v) ? v.map((x) => x.trim()).filter(Boolean) : typeof v === "string" && v ? [v.trim()] : [], empty = v === null || v === "";
      if (f.to) { const id = v && typeof v === "object" && "id" in v ? v.id : v; d[`${f.name}Id`] = id || null; continue; }
      switch (f.raw) {
        case "FULL_NAME": d[f.name] = { ...d[f.name], [f.key]: v ?? "" }; break;
        case "CURRENCY": { const m = typeof v === "number" ? { amount: v, currency: "USD" } : (v as Money | null); d[f.name] = m ? { amountMicros: cents(m.amount), currencyCode: m.currency } : { amountMicros: null, currencyCode: "" }; break; }
        case "EMAILS": d[f.name] = { primaryEmail: list[0]?.toLowerCase() ?? "", additionalEmails: list.slice(1).map((e) => e.toLowerCase()) }; break;
        case "PHONES": d[f.name] = { primaryPhoneNumber: list[0] ?? "", primaryPhoneCallingCode: "", primaryPhoneCountryCode: "", additionalPhones: list.slice(1).map((number) => ({ number, callingCode: "", countryCode: "" })) }; break;
        case "LINKS": d[f.name] = { primaryLinkUrl: v ?? "", primaryLinkLabel: "", secondaryLinks: [] }; break;
        case "RICH_TEXT": d[f.name] = { markdown: v ?? "" }; break;
        case "RATING": d[f.name] = empty ? null : `RATING_${v}`; break;
        case "ADDRESS": { const p = (v ?? {}) as Partial<Place>; d[f.name] = { addressStreet1: p.street ?? "", addressStreet2: "", addressCity: p.city ?? "", addressState: p.state ?? "", addressPostcode: p.postcode ?? "", addressCountry: p.country ?? "" }; break; }
        case "DATE_TIME": d[f.name] = empty ? null : f.type === "date" ? `${String(v).slice(0, 10)}T00:00:00.000Z` : new Date(String(v)).toISOString(); break;
        case "TEXT": d[f.name] = v ?? ""; break;
        default: d[f.name] = empty ? null : v;
      }
    }
    return d;
  }

  function rule(fields: Mapped[], r: Rule): Json {
    const f = fields.find((x) => x.key === r.field) ?? fail(r.field), at = (x: Json): Json => ({ [f.name]: x }), v = r.value, list = Array.isArray(v) ? v : [String(v ?? "")], NULL = { is: "NULL" }, day = 86_400_000;
    /** The columns text can be in. */
    const texts = (t: Json, json: Json): Json[] => f.raw === "FULL_NAME" ? [at({ [f.key]: t })] : f.raw === "EMAILS" ? [at({ primaryEmail: t }), at({ additionalEmails: json })] : f.raw === "PHONES" ? [at({ primaryPhoneNumber: t }), at({ additionalPhones: json })] : f.raw === "LINKS" ? [at({ primaryLinkUrl: t })]
      : f.raw === "RICH_TEXT" ? [at({ markdown: t })] : f.raw === "ADDRESS" ? ["Street1", "City", "State", "Postcode", "Country"].map((p) => at({ [`address${p}`]: t })) : [at(t)];
    const first = (t: Json): Json => f.raw === "EMAILS" ? at({ primaryEmail: t }) : f.raw === "PHONES" ? at({ primaryPhoneNumber: t }) : texts(t, t)[0]!;
    const worded = f.to === undefined && ["text", "long", "emails", "phones", "link", "place", "member"].includes(f.type);
    const empty: Json = f.to ? { [`${f.name}Id`]: NULL } : f.raw === "ADDRESS" ? every(...texts({}, {}).map((x) => { const [k] = Object.keys(x[f.name]); return some(at({ [k!]: NULL }), at({ [k!]: { eq: "" } })); })) : worded ? some(first(NULL), first({ eq: "" })) : f.type === "money" ? at({ amountMicros: NULL }) : f.type === "choices" ? some(at(NULL), at({ isEmptyArray: true })) : at(NULL);
    const want = f.type === "phones" ? String(v ?? "").replace(/[^\d]/g, "").replace(/^0+/, "") : v, has = some(...texts({ ilike: like(want) }, { ilike: like(want) }));
    const stars = (test: (n: number) => boolean) => at({ in: [1, 2, 3, 4, 5].filter(test).map((n) => `RATING_${n}`) });
    const sized = (op: "gt" | "lt" | "eq"): Json => f.type === "money" ? at({ amountMicros: { [op]: cents(Number(v)) } }) : f.type === "rating" ? stars((n) => op === "gt" ? n > Number(v) : op === "lt" ? n < Number(v) : n === Number(v)) : at({ [op]: Number(v) });
    const moment = (t: number) => f.raw === "DATE" ? new Date(t).toISOString().slice(0, 10) : new Date(t).toISOString();
    const anyOf: Json = f.to ? { [`${f.name}Id`]: { in: list } } : f.type === "choices" ? at({ containsAny: list }) : at({ in: list });
    switch (r.op) {
      case "empty": return empty;
      case "filled": return { not: empty };
      case "has": return has;
      case "hasnt": return { not: every(has, { not: empty }) };
      case "starts": return some(...texts({ ilike: like(v).slice(1) }, { ilike: `%"${like(v).slice(1)}` }));
      case "is": return f.type === "yes" ? (v === false || v === "false" ? some(at({ eq: false }), at(NULL)) : at({ eq: true })) : worded ? some(...texts({ ilike: like(v).slice(1, -1) }, { ilike: `%"${like(v).slice(1, -1)}"%` })) : sized("eq");
      case "isnt": return worded ? { not: every({ not: empty }, rule(fields, { ...r, op: "is" })) } : some(empty, { not: sized("eq") });
      case "more": return sized("gt");
      case "less": return sized("lt");
      case "before": return at({ lt: moment(Date.parse(String(v))) });
      case "after": return at({ gt: moment(Date.parse(String(v))) });
      case "past": return every(at({ gte: moment(Date.now() - Number(v) * day) }), at({ lte: moment(Date.now()) }));
      case "next": return every(at({ gte: moment(Date.now()) }), at({ lte: moment(Date.now() + Number(v) * day) }));
      case "any": return anyOf;
      case "none": return some(empty, { not: anyOf });
    }
  }
  const filtered = (fields: Mapped[], f: Filter): Json | null => { const all = f.rules.map((r) => "rules" in r ? filtered(fields, r) : rule(fields, r)).filter((x) => x !== null); return all.length ? (f.match === "all" ? { and: all } : { or: all }) : null; };
  const searched = (kind: Kind, words: string): Json => every(...words.trim().split(/\s+/).slice(0, 6).map((w) => {
    const t = { ilike: like(w) }, digits = w.replace(/\D/g, "").replace(/^0+/, "");
    return some(...(kind === "person" ? [{ name: { firstName: t } }, { name: { lastName: t } }, { emails: { primaryEmail: t } }, { emails: { additionalEmails: t } }, { jobTitle: t }, ...(digits.length > 3 ? [{ phones: { primaryPhoneNumber: { ilike: like(digits) } } }] : [])] : kind === "company" ? [{ name: t }, { domainName: { primaryLinkUrl: t } }] : kind === "deal" ? [{ name: t }] : [{ title: t }, { bodyV2: { markdown: t } }]));
  }));
  function sorted(fields: Mapped[], s?: Sort): Json[] {
    const f = s ? (fields.find((x) => x.key === s.field) ?? fail(s.field)) : null, way = s?.down ? "DescNullsLast" : "AscNullsLast";
    const by: Json = !f ? { createdAt: "DescNullsLast" } : f.to ? { [f.name]: f.to === "person" ? { name: { firstName: way } } : { name: way } } : { [f.name]: f.raw === "FULL_NAME" ? { [f.key]: way } : f.raw === "CURRENCY" ? { amountMicros: way } : f.raw === "EMAILS" ? { primaryEmail: way } : f.raw === "PHONES" ? { primaryPhoneNumber: way } : f.raw === "LINKS" ? { primaryLinkUrl: way } : f.raw === "ADDRESS" ? { addressCity: way } : f.raw === "RICH_TEXT" ? { markdown: way } : way };
    return [by, { id: "AscNullsLast" }];
  }
  const binned = { not: { deletedAt: { is: "NULL" } } };
  async function page(kind: Kind, filter: Json | null, order: Json[], first: number, after?: string) {
    const { fields } = (await schema())[kind], one = ONE[kind], many = low(MANY[kind]);
    const d = await ask("graphql", `query($f:${one}FilterInput,$o:[${one}OrderByInput],$n:Int,$a:String){r:${many}(filter:$f,orderBy:$o,first:$n,after:$a){totalCount edges{node{${picked(kind, fields)}}} pageInfo{hasNextPage endCursor}}}`, { f: filter ?? {}, o: order, n: first, a: after });
    return { items: (d.r.edges as Json[]).map((e) => item(kind, fields, e.node)), next: d.r.pageInfo.hasNextPage ? (d.r.pageInfo.endCursor as string) : null, total: Number(d.r.totalCount ?? 0) };
  }
  const groups = <T>(list: T[], n: number) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
  const TARGET = { person: "targetPersonId", company: "targetCompanyId", deal: "targetOpportunityId" } as Record<string, string>;
  async function tie(kind: "task" | "note", list: { id: string; about: { kind: Kind; id: string }[] }[], fresh: boolean) {
    const one = ONE[kind];
    if (!fresh) await ask("graphql", `mutation($f:${one}TargetFilterInput!){destroy${one}Targets(filter:$f){id}}`, { f: { [`${kind}Id`]: { in: list.map((x) => x.id) } } });
    const data = list.flatMap((x) => x.about.map((a) => ({ [`${kind}Id`]: x.id, [TARGET[a.kind] ?? fail(a.kind)]: a.id })));
    for (const g of groups(data, 60)) await ask("graphql", `mutation($d:[${one}TargetCreateInput!]!){create${one}Targets(data:$d){id}}`, { d: g });
  }
  const bulk = async (kind: Kind, what: "delete" | "restore" | "destroy", ids: string[]) => { for (const g of groups(ids, 60)) await ask("graphql", `mutation($f:${ONE[kind]}FilterInput!){${what}${MANY[kind]}(filter:$f){id}}`, { f: what === "delete" ? { id: { in: g } } : { and: [{ id: { in: g } }, what === "restore" ? binned : { or: [{ deletedAt: { is: "NULL" } }, binned] }] } }); };

  const crm: Crm = {
    async fields(kind) { return (await schema())[kind].fields.map(({ name: _, raw: __, ...f }) => f); },
    async list(kind, q = {}) {
      const { fields } = (await schema())[kind], parts = [q.filter ? filtered(fields, q.filter) : null, q.search?.trim() ? searched(kind, q.search) : null, q.deleted ? binned : null];
      if (q.about) {
        if (kind !== "task" && kind !== "note") throw new CrmError("invalid", "Only tasks and notes are about a record.");
        const d = await ask("graphql", `query($f:${ONE[kind]}TargetFilterInput){r:${kind}Targets(filter:$f,first:200,orderBy:[{createdAt:DescNullsLast}]){edges{node{${kind}Id}}}}`, { f: { or: Object.values(TARGET).map((t) => ({ [t]: { eq: q.about } })) } });
        const ids = (d.r.edges as Json[]).map((e) => e.node[`${kind}Id`] as string);
        if (!ids.length) return { items: [], next: null, total: 0 };
        parts.push({ id: { in: ids } });
      }
      const all = parts.filter((x) => x !== null);
      return page(kind, all.length ? { and: all } : null, sorted(fields, q.sort), Math.min(Math.max(q.limit ?? 50, 1), 200), q.cursor);
    },
    async get(kind, ids) {
      const found = new Map<string, Item>();
      for (const g of groups([...new Set(ids)], 100)) for (const i of (await page(kind, { id: { in: g } }, [{ id: "AscNullsLast" }], 100)).items) found.set(i.id, i);
      return [...new Set(ids)].map((id) => found.get(id)).filter((i) => i !== undefined);
    },
    async find(kind, by) {
      const out = new Map<string, Item>();
      for (const g of groups([...new Set(by.map((x) => x.trim().toLowerCase()).filter(Boolean))], 40)) {
        const f = some(...g.flatMap((x): Json[] => kind === "person" ? [{ emails: { primaryEmail: { ilike: like(x).slice(1, -1) } } }, { emails: { additionalEmails: { ilike: `%"${like(x).slice(1, -1)}"%` } } }] : ["", "www."].flatMap((w) => [{ domainName: { primaryLinkUrl: { ilike: `%//${w}${like(x).slice(1)}` } } }, { domainName: { primaryLinkUrl: { ilike: `${w}${like(x).slice(1)}` } } }])));
        for (const i of (await page(kind, f, [{ id: "AscNullsLast" }], 200)).items) out.set(i.id, i);
      }
      if (kind === "person") return [...out.values()];
      const want = new Set(by.map((x) => x.trim().toLowerCase())), host = (u: string) => { try { return new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ""); } catch { return ""; } };
      return [...out.values()].filter((i) => want.has(host(String(i.values.website ?? ""))));
    },
    async create(kind, list) {
      const { fields } = (await schema())[kind], out: Item[] = [];
      for (const g of groups(list, 60)) {
        const d = await ask("graphql", `mutation($d:[${ONE[kind]}CreateInput!]!){r:create${MANY[kind]}(data:$d){${picked(kind, fields)}}}`, { d: g.map((x: New) => ({ ...(x.id ? { id: x.id } : {}), ...written(fields, x.values) })) });
        const made = (d.r as Json[]).map((n) => item(kind, fields, n)), tied = g.flatMap((x, i) => x.about?.length ? [{ id: made[i]!.id, about: x.about }] : []);
        if (tied.length && (kind === "task" || kind === "note")) { await tie(kind, tied, true); out.push(...(await crm.get(kind, made.map((m) => m.id)))); } else out.push(...made);
      }
      return out;
    },
    async change(kind, list) {
      const { fields } = (await schema())[kind], out: Item[] = [];
      for (const g of groups(list, 15)) {
        const vars = Object.fromEntries(g.flatMap((x, i) => [[`i${i}`, x.id], [`d${i}`, written(fields, x.values)]]));
        const d = await ask("graphql", `mutation(${g.map((_, i) => `$i${i}:UUID!,$d${i}:${ONE[kind]}UpdateInput!`).join(",")}){${g.map((_, i) => `a${i}:update${ONE[kind]}(id:$i${i},data:$d${i}){${picked(kind, fields)}}`).join(" ")}}`, vars);
        const tied = g.flatMap((x) => x.about ? [{ id: x.id, about: x.about }] : []);
        if (tied.length && (kind === "task" || kind === "note")) { await tie(kind, tied, false); out.push(...(await crm.get(kind, g.map((x) => x.id)))); } else out.push(...g.map((_, i) => item(kind, fields, d[`a${i}`])));
      }
      return out;
    },
    remove: (kind, ids) => bulk(kind, "delete", ids),
    restore: (kind, ids) => bulk(kind, "restore", ids),
    erase: (kind, ids) => bulk(kind, "destroy", ids),
    async merge(kind, keep, others) {
      const { fields } = (await schema())[kind], d = await ask("graphql", `mutation($i:[UUID!]!){r:merge${MANY[kind]}(ids:$i,conflictPriorityIndex:0){${picked(kind, fields)}}}`, { i: [keep, ...others] });
      return item(kind, fields, d.r);
    },
    async totals(kind, by, sum, filter) {
      const { fields } = (await schema())[kind], f = fields.find((x) => x.key === by) ?? fail(by), s = sum ? (fields.find((x) => x.key === sum) ?? fail(sum)) : null, cap = (n: string) => n[0]!.toUpperCase() + n.slice(1);
      if (f.type !== "choice" && f.type !== "member" && f.type !== "yes") throw new CrmError("invalid", "Totals go by a choice, an owner or a yes or no.");
      const col = s ? `sum${cap(s.name)}${s.type === "money" ? "AmountMicros" : ""}` : "", one = ONE[kind];
      const d = await ask("graphql", `query($f:${one}FilterInput){r:${low(MANY[kind])}GroupBy(groupBy:[{${f.name}:true}],filter:$f,limit:200){groupByDimensionValues totalCount ${col}}}`, { f: (filter && filtered(fields, filter)) ?? {} });
      return (d.r as Json[]).map((g) => ({ value: g.groupByDimensionValues[0] === null || g.groupByDimensionValues[0] === "" ? null : String(g.groupByDimensionValues[0]), count: Number(g.totalCount), sum: s ? Number(g[col] ?? 0) / (s.type === "money" ? 1_000_000 : 1) : 0 }));
    },
    async addField(kind, f) {
      const type = MAKE[f.type], s = (await schema())[kind];
      if (!type) throw new CrmError("invalid", "That type of field can’t be added.");
      const words = f.label.normalize("NFKD").replace(/[^A-Za-z0-9 ]/g, "").trim().split(/\s+/).filter(Boolean), stem = words.map((w, i) => i ? w[0]!.toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase()).join("").replace(/^\d+/, "") || "field";
      let name = `${stem}Field`.slice(0, 50);
      for (let i = 2; s.fields.some((x) => x.name === name); i++) name = `${stem}Field${i}`;
      await ask("metadata", "mutation($i:CreateOneFieldMetadataInput!){createOneField(input:$i){id}}", { i: { field: { objectMetadataId: s.id, type, name, label: f.label, isLabelSyncedWithName: false, ...(f.choices ? { options: options(f.choices) } : {}) } } });
      seen = null;
      return (await crm.fields(kind)).find((x) => x.key === name)!;
    },
    async changeField(kind, k, f) {
      const x = await fieldOf(kind, k);
      const d = await ask("metadata", "query($f:UUID!){field(id:$f){options}}", { f: x.id }).catch(() => ({ field: null })), old = (d.field?.options ?? []) as Json[];
      await ask("metadata", "mutation($i:UpdateOneFieldMetadataInput!){updateOneField(input:$i){id}}", { i: { id: x.id, update: { ...(f.label ? { label: f.label, isLabelSyncedWithName: false } : {}), ...(f.choices ? { options: options(f.choices).map((c) => ({ ...c, id: old.find((o) => o.value === c.value)?.id })) } : {}) } } });
      seen = null;
      return (await crm.fields(kind)).find((y) => y.key === k)!;
    },
    async removeField(kind, k) {
      const x = await fieldOf(kind, k);
      if (!x.custom) throw new CrmError("invalid", "Only fields you added can be removed.");
      await ask("metadata", "mutation($i:UpdateOneFieldMetadataInput!){updateOneField(input:$i){id}}", { i: { id: x.id, update: { isActive: false } } });
      await ask("metadata", "mutation($i:DeleteOneFieldInput!){deleteOneField(input:$i){id}}", { i: { id: x.id } });
      seen = null;
    },
    async prepare() {
      const s = await schema();
      for (const kind of ["person", "company", "deal", "task"] as const) if (!s[kind].fields.some((f) => f.name === OWNER)) await ask("metadata", "mutation($i:CreateOneFieldMetadataInput!){createOneField(input:$i){id}}", { i: { field: { objectMetadataId: s[kind].id, type: "TEXT", name: OWNER, label: "climbOS owner", description: "Who looks after it in climbOS. climbOS fills this in.", isLabelSyncedWithName: false } } });
      seen = null;
    },
    async listen(url, secret) {
      const { getRoles } = await ask("metadata", "{getRoles{id canBeAssignedToApiKeys canReadAllObjectRecords}}"), role = (getRoles as Json[]).find((r) => r.canBeAssignedToApiKeys && r.canReadAllObjectRecords);
      if (!role) throw new CrmError("refused", "climbOS’s key needs a role that can read every record.");
      const operations = Object.values(ONE).flatMap((o) => ["created", "updated", "deleted", "restored", "destroyed"].map((w) => `${low(o)}.${w}`));
      return (await ask("metadata", "mutation($i:CreateWebhookInput!){createWebhook(input:$i){id}}", { i: { targetUrl: url, operations, description: "climbOS", secret, roleId: role.id } })).createWebhook.id as string;
    },
    async hush(hook) { await ask("metadata", "mutation($i:UUID!){deleteWebhook(id:$i){id}}", { i: hook }); },
    async check() { const { currentWorkspace: w } = await ask("metadata", "{currentWorkspace{id displayName}}"); return { id: w.id, name: w.displayName ?? "" }; },
  };
  return crm;
}
const options = (list: Choice[]) => list.map((c, position) => ({ value: c.value.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "_$1") || `CHOICE_${position + 1}`, label: c.label, color: c.color, position }));

const KIND_OF: Record<string, Kind> = { person: "person", company: "company", opportunity: "deal", task: "task", note: "note" };
/** What a webhook from Twenty says, or null when climbOS doesn't follow that record. Check its signature first. */
export function heard(body: Json): { kind: Kind; what: "created" | "updated" | "deleted" | "restored" | "destroyed"; id: string; changed: string[]; at: number } | null {
  const [one, what] = String(body.eventName ?? "").split("."), kind = KIND_OF[one ?? ""], id = body.record?.id;
  if (!kind || typeof id !== "string" || !["created", "updated", "deleted", "restored", "destroyed"].includes(what ?? "")) return null;
  return { kind, what: what as "created", id, changed: ((body.updatedFields ?? []) as string[]).flatMap((f) => f === OWNER ? ["owner"] : f === "name" && kind === "person" ? ["firstName", "lastName"] : [KNOWN[kind][f.replace(/Id$/, "")]?.key ?? f]), at: Date.parse(body.eventDate ?? "") || Date.now() };
}
