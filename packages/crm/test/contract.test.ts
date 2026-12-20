// The same checks on the stand-in and, when a local Twenty is running (apps/crm/README.md), on the real one.
import { existsSync, readFileSync } from "node:fs";
import { afterAll, describe, expect, test } from "vitest";
import { CrmError, heard, matches, memory, twenty, type Crm, type Kind, type Rule } from "../src/index";

const file = new URL("../../../apps/crm/.env.local", import.meta.url), env = existsSync(file) ? Object.fromEntries(readFileSync(file, "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])) : {};
const up = env.CRM_URL ? await fetch(`${env.CRM_URL}/healthz`).then((r) => r.ok, () => false) : false;

const suites: [string, () => Crm][] = [["stand-in", () => memory()]];
if (up) suites.push(["Twenty", () => twenty(env.CRM_URL!, env.CRM_KEY!)]); else console.log("No local Twenty is running, so only the stand-in is checked.");
for (const [name, open] of suites) describe(name, { timeout: 120_000 }, () => {
  const crm = open(), tag = `t${Date.now().toString(36)}`, made: [Kind, string][] = [];
  const add = async (...a: Parameters<Crm["create"]>) => { const r = await crm.create(...a); for (const i of r) made.push([i.kind, i.id]); return r; };
  afterAll(async () => { for (const k of ["task", "note", "deal", "person", "company"] as const) await crm.erase(k, made.filter(([x]) => x === k).map(([, id]) => id)); });

  test("is ready and knows its fields", async () => {
    await crm.prepare();
    expect((await crm.check()).name).toBeTruthy();
    const keys = (await crm.fields("person")).map((f) => f.key);
    expect(keys).toEqual(expect.arrayContaining(["firstName", "lastName", "emails", "phones", "jobTitle", "company", "linkedin", "owner", "createdAt", "updatedAt"]));
    expect((await crm.fields("deal")).find((f) => f.key === "stage")!.choices!.map((c) => c.value)).toContain("NEW");
  });

  test("keeps what is written", async () => {
    const [c] = await add("company", [{ values: { name: `${tag} Acme`, website: `https://www.${tag}.test`, revenue: { amount: 1200.5, currency: "EUR" }, address: { street: "1 Main St", city: "Dhaka", state: "", postcode: "1207", country: "Bangladesh" } } }]);
    expect(c!.values).toMatchObject({ name: `${tag} Acme`, revenue: { amount: 1200.5, currency: "EUR" }, address: { city: "Dhaka" } });
    const [p] = await add("person", [{ values: { firstName: "Ada", lastName: tag, emails: [`Ada@${tag}.test`, `ada2@${tag}.test`], phones: ["+8801711000000"], jobTitle: "Engineer", company: c!.id, owner: "user1" } }]);
    expect(p).toMatchObject({ kind: "person", title: `Ada ${tag}`, values: { emails: [`ada@${tag}.test`, `ada2@${tag}.test`], phones: ["+8801711000000"], company: { kind: "company", id: c!.id, title: `${tag} Acme` }, owner: "user1", linkedin: null } });
    const [d] = await add("deal", [{ values: { name: `${tag} deal`, amount: { amount: 500, currency: "USD" }, closeDate: "2027-01-31", company: c!.id, person: p!.id, stage: "MEETING" } }]);
    expect(d!.values).toMatchObject({ closeDate: "2027-01-31", stage: "MEETING", person: { id: p!.id, title: `Ada ${tag}` } });
    const [t] = await add("task", [{ values: { title: `${tag} call`, due: "2027-01-02T09:00:00.000Z", body: "Ask about **price**" }, about: [{ kind: "person", id: p!.id }, { kind: "deal", id: d!.id }] }]);
    expect(t!.about.map((a) => a.id).sort()).toEqual([p!.id, d!.id].sort());
    expect(t!.values).toMatchObject({ status: "TODO", due: "2027-01-02T09:00:00.000Z" });
    expect((await crm.list("task", { about: d!.id })).items.map((i) => i.id)).toEqual([t!.id]);
    expect((await crm.find("person", [`ADA2@${tag}.test`])).map((i) => i.id)).toEqual([p!.id]);
    expect((await crm.find("company", [`${tag}.test`])).map((i) => i.id)).toEqual([c!.id]);
    const [e] = await crm.change("person", [{ id: p!.id, values: { jobTitle: "", company: null } }]);
    expect(e!.values).toMatchObject({ firstName: "Ada", jobTitle: null, company: null });
    await expect(crm.create("person", [{ values: { firstName: "Copy", emails: [`ada@${tag}.test`] } }])).rejects.toMatchObject({ code: "duplicate" });
    await expect(crm.create("person", [{ values: { nothing: 1 } }])).rejects.toBeInstanceOf(CrmError);
  });

  test("filters, sorts, searches and pages like its own check says", async () => {
    const people = await add("person", Array.from({ length: 7 }, (_, i) => ({ values: { firstName: `P${i}`, lastName: `${tag}list`, emails: i % 2 ? [`p${i}@${tag}list.test`] : [], jobTitle: i < 3 ? "Sales lead" : i < 5 ? "Buyer" : "" } })));
    const only = { field: "lastName", op: "is" as const, value: `${tag}list` };
    const rules: Rule[] = [{ field: "emails", op: "empty" }, { field: "emails", op: "filled" }, { field: "jobTitle", op: "has", value: "sales" }, { field: "jobTitle", op: "hasnt", value: "sales" }, { field: "jobTitle", op: "is", value: "buyer" }, { field: "jobTitle", op: "isnt", value: "buyer" }, { field: "jobTitle", op: "empty" }, { field: "firstName", op: "starts", value: "p" }, { field: "emails", op: "has", value: "p1@" }, { field: "createdAt", op: "past", value: 1 }, { field: "company", op: "empty" }, { field: "owner", op: "none", value: ["user9"] }];
    for (const r of rules) {
      const filter = { match: "all" as const, rules: [only, r] }, got = (await crm.list("person", { filter })).items.map((i) => i.title).sort();
      expect([r.op, r.field, got]).toEqual([r.op, r.field, people.filter((p) => matches(filter, p.values, Date.now() + 5000)).map((p) => p.title).sort()]);
    }
    const either = await crm.list("person", { filter: { match: "all", rules: [only, { match: "any", rules: [{ field: "firstName", op: "is", value: "P0" }, { field: "firstName", op: "is", value: "P6" }] }] } });
    expect(either.total).toBe(2);
    const one = await crm.list("person", { filter: { match: "all", rules: [only] }, sort: { field: "firstName", down: true }, limit: 4 }), two = await crm.list("person", { filter: { match: "all", rules: [only] }, sort: { field: "firstName", down: true }, limit: 4, cursor: one.next! });
    expect([...one.items, ...two.items].map((i) => i.values.firstName)).toEqual(["P6", "P5", "P4", "P3", "P2", "P1", "P0"]);
    expect([one.total, two.next]).toEqual([7, null]);
    expect((await crm.list("person", { search: `p3 ${tag}list` })).items.map((i) => i.values.firstName)).toEqual(["P3"]);
  });

  test("totals, the bin, and merging", async () => {
    await add("deal", [["NEW", 100], ["NEW", 50], ["PROPOSAL", 7]].map(([stage, amount]) => ({ values: { name: `${tag}sum`, stage: stage as string, amount: { amount: amount as number, currency: "USD" } } })));
    const t = await crm.totals("deal", "stage", "amount", { match: "all", rules: [{ field: "name", op: "is", value: `${tag}sum` }] });
    expect(t.sort((a, b) => b.sum - a.sum)).toEqual([{ value: "NEW", count: 2, sum: 150 }, { value: "PROPOSAL", count: 1, sum: 7 }]);
    const [a, b] = await add("person", [{ values: { firstName: "Keep", lastName: tag, emails: [`keep@${tag}.test`] } }, { values: { firstName: "Other", lastName: tag, emails: [`other@${tag}.test`], jobTitle: "CFO" } }]);
    const [n] = await add("note", [{ values: { title: `${tag} note`, body: "Hello" }, about: [{ kind: "person", id: b!.id }] }]);
    await crm.remove("person", [b!.id]);
    expect(await crm.get("person", [b!.id])).toEqual([]);
    expect((await crm.list("person", { deleted: true, search: `other ${tag}` })).total).toBe(1);
    await crm.restore("person", [b!.id]);
    const m = await crm.merge("person", a!.id, [b!.id]);
    expect(m).toMatchObject({ id: a!.id, values: { firstName: "Keep", jobTitle: "CFO" } });
    expect((m.values.emails as string[]).sort()).toEqual([`keep@${tag}.test`, `other@${tag}.test`]);
    expect((await crm.list("note", { about: a!.id })).items.map((i) => i.id)).toEqual([n!.id]);
  });

  test("a team's own fields", async () => {
    const f = await crm.addField("person", { label: `Plan ${tag}`, type: "choice", choices: [{ value: "FREE", label: "Free", color: "gray" }, { value: "PAID", label: "Paid", color: "green" }] });
    expect(f).toMatchObject({ custom: true, type: "choice", label: `Plan ${tag}` });
    const [p] = await add("person", [{ values: { firstName: "Field", lastName: tag, [f.key]: "PAID" } }]);
    expect(p!.values[f.key]).toBe("PAID");
    expect((await crm.list("person", { filter: { match: "all", rules: [{ field: f.key, op: "any", value: ["PAID"] }] } })).total).toBe(1);
    await crm.changeField("person", f.key, { label: `Tier ${tag}` });
    expect((await crm.fields("person")).find((x) => x.key === f.key)!.label).toBe(`Tier ${tag}`);
    await crm.removeField("person", f.key);
    expect((await crm.fields("person")).some((x) => x.key === f.key)).toBe(false);
  });
});

test("what the webhook says", () => {
  expect(heard({ eventName: "opportunity.updated", record: { id: "x" }, updatedFields: ["stage", "climbosOwner", "pointOfContactId"], eventDate: "2026-12-20T00:00:00Z" })).toMatchObject({ kind: "deal", what: "updated", id: "x", changed: ["stage", "owner", "person"] });
  expect(heard({ eventName: "workflow.created", record: { id: "x" } })).toBeNull();
});
