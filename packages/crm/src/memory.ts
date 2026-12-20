// A CRM in memory, for tests. It keeps the same promises as the real one; test/contract.test.ts runs the same checks on both.
import { CrmError, domainOf, idIn, matches, NONE, titleOf, type Choice, type Crm, type Field, type Item, type Kind, type Ref, type Value, type Values } from "./index";

const pick = (...l: [string, string, string][]): Choice[] => l.map(([value, label, color]) => ({ value, label, color }));
const f = (key: string, label: string, type: Field["type"], more: Partial<Field> = {}): Field => ({ id: key, key, label, type, custom: false, ...more });
const owner = f("owner", "Owner", "member"), times = [f("createdAt", "Added", "time", { fixed: true }), f("updatedAt", "Last changed", "time", { fixed: true })], linkedin = f("linkedin", "LinkedIn", "link"), company = f("company", "Company", "record", { to: "company" });
const FIELDS = (): Record<Kind, Field[]> => ({
  person: [f("firstName", "First name", "text"), f("lastName", "Last name", "text"), f("emails", "Email", "emails"), f("phones", "Phone", "phones"), f("jobTitle", "Job title", "text"), company, linkedin, owner, ...times],
  company: [f("name", "Name", "text"), f("website", "Website", "link"), f("address", "Address", "place"), f("revenue", "Yearly revenue", "money"), linkedin, owner, ...times],
  deal: [f("name", "Name", "text"), f("stage", "Stage", "choice", { choices: pick(["NEW", "New", "red"], ["SCREENING", "Screening", "purple"], ["MEETING", "Meeting", "sky"], ["PROPOSAL", "Proposal", "turquoise"], ["CUSTOMER", "Customer", "yellow"]) }), f("amount", "Amount", "money"), f("closeDate", "Close date", "date"), company, f("person", "Person", "record", { to: "person" }), owner, ...times],
  task: [f("title", "Title", "text"), f("status", "Status", "choice", { choices: pick(["TODO", "To do", "sky"], ["IN_PROGRESS", "In progress", "purple"], ["DONE", "Done", "green"]) }), f("due", "Due", "time"), f("body", "Details", "long"), owner, ...times],
  note: [f("title", "Title", "text"), f("body", "Text", "long"), ...times],
});

export function memory(): Crm & { rows: Map<string, Item> } {
  const rows = new Map<string, Item>(), fields = FIELDS();
  const blank = (x: Field): Value => x.type === "emails" || x.type === "phones" || x.type === "choices" ? [] : x.type === "yes" ? false : x.key === "stage" ? "NEW" : x.key === "status" ? "TODO" : null;
  const refTo = (kind: Kind, id: string): Ref => { const r = rows.get(id); if (!r) throw new CrmError("invalid", "That record isn’t there."); return { kind, id, title: r.title }; };
  function tidy(kind: Kind, values: Values): Values {
    const out: Values = {};
    for (const [k, v] of Object.entries(values)) {
      const x = fields[kind].find((y) => y.key === k);
      if (!x) throw new CrmError("invalid", `There’s no field called ${k}.`);
      if (x.fixed) continue;
      const id = idIn(v);
      out[k] = x.to ? (id ? refTo(x.to, id) : null) : x.type === "emails" ? (Array.isArray(v) ? v : v ? [String(v)] : []).map((e) => e.trim().toLowerCase()) : x.type === "time" && v ? new Date(String(v)).toISOString() : x.type === "date" && v ? String(v).slice(0, 10) : v === "" ? null : v;
    }
    return out;
  }
  const unique = (i: Item) => { if (i.kind !== "person" && i.kind !== "company") return; const mine = i.kind === "person" ? (i.values.emails as string[])[0] : domainOf(String(i.values.website ?? "")); if (mine && [...rows.values()].some((r) => r.id !== i.id && r.kind === i.kind && !r.deletedAt && (r.kind === "person" ? (r.values.emails as string[])[0] : domainOf(String(r.values.website ?? ""))) === mine)) throw new CrmError("duplicate", "That record already exists. Emails and websites can belong to one record only."); };
  const full = (i: Item): Values => ({ ...i.values, createdAt: new Date(i.createdAt).toISOString(), updatedAt: new Date(i.updatedAt).toISOString() });
  const shown = (i: Item): Item => structuredClone({ ...i, values: { ...Object.fromEntries(fields[i.kind].filter((x) => !x.fixed).map((x) => [x.key, i.values[x.key] ?? blank(x)])), createdAt: new Date(i.createdAt).toISOString(), updatedAt: new Date(i.updatedAt).toISOString() } });
  const sortable = (v: Value | undefined) => v === null || v === undefined || (Array.isArray(v) && !v.length) ? null : typeof v === "object" && !Array.isArray(v) ? ("amount" in v ? v.amount : "title" in v ? v.title.toLowerCase() : v.city) : Array.isArray(v) ? v[0]! : typeof v === "string" ? v.toLowerCase() : v;
  const crm: Crm & { rows: Map<string, Item> } = {
    rows,
    async fields(kind) { return structuredClone(fields[kind]); },
    async list(kind, q = {}) {
      const words = (q.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const found = [...rows.values()].filter((i) => i.kind === kind && Boolean(i.deletedAt) === Boolean(q.deleted) && matches(q.filter ?? NONE, full(i)) && (!q.about || i.about.some((a) => a.id === q.about)) && words.every((w) => [i.title, ...((i.values.emails as string[]) ?? []), ...((i.values.phones as string[]) ?? []), i.values.website, i.values.jobTitle, i.values.body].some((x) => String(x ?? "").toLowerCase().includes(w))));
      const s = q.sort ?? { field: "createdAt", down: true };
      found.sort((a, b) => { const x = sortable(full(a)[s.field]), y = sortable(full(b)[s.field]); return x === y ? a.id.localeCompare(b.id) : x === null ? 1 : y === null ? -1 : (x < y ? -1 : 1) * (s.down ? -1 : 1); });
      const from = Number(q.cursor ?? 0), to = from + Math.min(Math.max(q.limit ?? 50, 1), 200);
      return { items: found.slice(from, to).map(shown), next: to < found.length ? String(to) : null, total: found.length };
    },
    async get(kind, ids) { return [...new Set(ids)].map((id) => rows.get(id)).filter((i) => i !== undefined && i.kind === kind && !i.deletedAt).map((i) => shown(i!)); },
    async find(kind, by) { const want = new Set(by.map((x) => x.trim().toLowerCase())); return [...rows.values()].filter((i) => i.kind === kind && !i.deletedAt && (kind === "person" ? ((i.values.emails as string[]) ?? []).some((e) => want.has(e)) : want.has(domainOf(String(i.values.website ?? ""))))).map(shown); },
    async create(kind, list) {
      return list.map((n) => {
        const at = Date.now(), values = { ...Object.fromEntries(fields[kind].filter((x) => !x.fixed).map((x) => [x.key, blank(x)])), ...tidy(kind, n.values) }, i: Item = { id: n.id ?? crypto.randomUUID(), kind, title: titleOf(kind, values), about: (n.about ?? []).map((a) => refTo(a.kind, a.id)), values, createdAt: at, updatedAt: at, deletedAt: null };
        if (rows.has(i.id)) throw new CrmError("duplicate", "That record already exists.");
        unique(i); rows.set(i.id, i); return shown(i);
      });
    },
    async change(kind, list) {
      return list.map((c) => {
        const old = rows.get(c.id);
        if (!old || old.kind !== kind || old.deletedAt) throw new CrmError("not_found", "That record isn’t there any more.");
        const values = { ...old.values, ...tidy(kind, c.values) }, i: Item = { ...old, values, title: titleOf(kind, values), updatedAt: Date.now(), ...(c.about ? { about: c.about.map((a) => refTo(a.kind, a.id)) } : {}) };
        unique(i); rows.set(i.id, i); return shown(i);
      });
    },
    async remove(kind, ids) { for (const id of ids) { const i = rows.get(id); if (i?.kind === kind && !i.deletedAt) rows.set(id, { ...i, deletedAt: Date.now() }); } },
    async restore(kind, ids) { for (const id of ids) { const i = rows.get(id); if (i?.kind === kind) rows.set(id, { ...i, deletedAt: null }); } },
    async erase(kind, ids) { for (const id of ids) if (rows.get(id)?.kind === kind) rows.delete(id); },
    async merge(kind, keep, others) {
      const all = [keep, ...others].map((id) => rows.get(id)).filter((i) => i?.kind === kind) as Item[], first = all[0];
      if (!first || all.length !== others.length + 1) throw new CrmError("not_found", "That record isn’t there any more.");
      const values = { ...first.values };
      for (const x of fields[kind]) for (const o of all.slice(1)) { const a = values[x.key], b = o.values[x.key] ?? null; if (Array.isArray(a) && Array.isArray(b)) values[x.key] = [...new Set([...a, ...b])]; else if (a === null || a === undefined) values[x.key] = b; }
      const i = { ...first, values, title: titleOf(kind, values), updatedAt: Date.now() }, gone = new Set(others), me: Ref = { kind, id: keep, title: i.title };
      for (const id of others) rows.delete(id);
      rows.set(keep, i);
      for (const r of rows.values()) rows.set(r.id, { ...r, about: r.about.map((a) => gone.has(a.id) ? me : a), values: Object.fromEntries(Object.entries(r.values).map(([k, v]) => [k, gone.has(idIn(v) ?? "") ? me : v])) });
      return shown(rows.get(keep)!);
    },
    async totals(kind, by, sum, filter) {
      const out = new Map<string | null, { count: number; sum: number }>();
      for (const i of rows.values()) if (i.kind === kind && !i.deletedAt && matches(filter ?? NONE, full(i))) { const v = i.values[by], k = v === null || v === undefined ? null : String(v), t = out.get(k) ?? { count: 0, sum: 0 }, m = sum ? i.values[sum] : 0; t.count++; t.sum += m && typeof m === "object" && "amount" in m ? m.amount : Number(m ?? 0); out.set(k, t); }
      return [...out].map(([value, t]) => ({ value, ...t }));
    },
    async addField(kind, n) { const key = `${n.label.toLowerCase().replace(/[^a-z0-9]+(.)?/g, (_, c: string) => (c ?? "").toUpperCase())}Field`, x = f(key, n.label, n.type, { custom: true, ...(n.choices ? { choices: n.choices } : {}) }); fields[kind].splice(-2, 0, x); return structuredClone(x); },
    async changeField(kind, key, n) { const x = fields[kind].find((y) => y.key === key); if (!x) throw new CrmError("invalid", `There’s no field called ${key}.`); Object.assign(x, n); return structuredClone(x); },
    async removeField(kind, key) { if (!fields[kind].find((y) => y.key === key)?.custom) throw new CrmError("invalid", "Only fields you added can be removed."); fields[kind] = fields[kind].filter((y) => y.key !== key); },
    async prepare() {}, async listen() { return "hook"; }, async hush() {}, async check() { return { id: "memory", name: "Practice CRM" }; },
  };
  return crm;
}
