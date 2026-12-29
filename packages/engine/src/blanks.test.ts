// Blanks in a mass email, filled in for each reader the way a sending tool does.
import { expect, test } from "vitest";
import { blanksIn, companyOf, fill, readdress, unfilled, usesCompany, varies, type Fills } from "./blanks.ts";
import { personas } from "./index.ts";
import type { Persona } from "./types.ts";

const ann: Persona = { ...personas[0]!, id: "ann", name: "Ann-Marie O’Neil", occupation: "Recruiter", country: "Ireland", work: { ...personas[0]!.work!, industry: "software" }, life: { place: "city", region: "Cork", home: "alone", net: "fast", schooling: "degree", pays: [] } };
const bo: Persona = { ...ann, id: "bo", name: "Bo", life: undefined };
const kinds = (t: string) => blanksIn(t).map((b) => [b.raw, b.kind]);

test("finds the blanks of the usual sending tools, once each", () => {
  expect(kinds("Dear [Full Name], a role at [Company Name]. [Full Name]!")).toEqual([["[Full Name]", "name"], ["[Company Name]", "company"]]);
  expect(kinds("Hi {{first_name}} {{lastName}} {{ company }} {first_name} *|FNAME|* %FIRSTNAME% <<First Name>> {{city}} {{job_title}} {{country}} {{industry}}").map((k) => k[1]))
    .toEqual(["first", "last", "company", "first", "first", "first", "first", "city", "job", "country", "industry"]);
  expect(kinds("{{icebreaker}} [Pain point] {{custom.offer}}").map((k) => k[1])).toEqual(["own", "own", "own"]);
});
test("leaves what only looks like a blank", () => {
  for (const t of ["See [our site](https://x.test) and [1].", "[email] [phone] [name] [link] [order]", "if (a) { b }", "{ color: red }", "50% off and 20% back", "a <b>word</b>", "[x] done [ ] open", "Fig. [A]"]) expect(blanksIn(t), t).toEqual([]);
});
test("Word's own merge marks are blanks when the name is a known one or has an underscore", () => {
  expect(kinds("Dear «First_Name» «LastName», «Name» of «Company», «Discount_code» and «Numéro_client». «Your_Name»")).toEqual([["«First_Name»", "first"], ["«LastName»", "last"], ["«Name»", "name"], ["«Company»", "company"], ["«Discount_code»", "own"], ["«Numéro_client»", "own"], ["«Your_Name»", "sender"]]);
  expect(fill("Dear «First_Name» at «Company», code «Discount_code»", ann, { fills: { all: { "«Discount_code»": "TEA10" } } })).toBe(`Dear Ann-Marie at ${companyOf(ann)}, code TEA10`);
  expect(fill("<p>Dear «Name»</p>", ann, { html: true })).toBe("<p>Dear Ann-Marie O’Neil</p>");
  expect(unfilled("«Discount_code» «Name»", {})).toEqual(["«Discount_code»"]);
  // In Word's own list of addresses a title is Mr or Ms, so nobody is greeted by their job.
  expect(kinds("Dear «Title» «Last_Name», «Job_Title»").map((k) => k[1])).toEqual(["own", "last", "job"]);
});
test("words in French quotation marks stay as they are", () => {
  for (const t of ["Elle a dit «Bonjour».", "« Name »", "«\u00a0Company\u00a0»", "Le journal «Yearly» et «Archive»", "«Les Misérables»", "«Hola», dijo", "«Shop» «My» «Product»", "»Name«"]) { expect(blanksIn(t), t).toEqual([]); expect(fill(t, ann), t).toBe(t); }
});
test("each reader gets their own words, the same every time", () => {
  const t = "Hi {{first_name}}, is {{company}} hiring in {{city}}? [Full Name], %LASTNAME%";
  expect(fill(t, ann)).toBe(`Hi Ann-Marie, is ${companyOf(ann)} hiring in Cork? Ann-Marie O’Neil, O’Neil`);
  expect(fill(t, ann)).toBe(fill(t, ann));
  expect(companyOf(bo)).not.toBe(companyOf({ ...bo, id: "cy" }));
});
test("a fallback is used when the reader has nothing for it", () => {
  expect(fill('Hi {{last_name | default: "there"}}, {{city|your town}}', bo)).toBe("Hi there, your town");
  expect(blanksIn("{{first_name|there}} {{company}}").map((b) => b.fallback)).toEqual(["there", null]);
  expect(fill("Hi {first_name|there}, {last_name|friend}", bo)).toBe("Hi Bo, friend");
  expect(fill("In {{city}}!", bo)).toBe("In Ireland!");
});
test("one of several greetings is chosen for each reader", () => {
  const t = "{Hi|Hello|Hey} there", all = new Set(["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => fill(t, { ...bo, id })));
  expect([...all].every((x) => ["Hi there", "Hello there", "Hey there"].includes(x))).toBe(true);
  expect(all.size).toBeGreaterThan(1);
});
test("the person's own blanks use the line written for the reader, or the text typed for everyone", () => {
  const fills: Fills = { each: { "{{icebreaker}}": { ann: "Loved your talk." } }, all: { "[Offer]": "20% off" } };
  expect(fill("{{icebreaker}} [Offer] {{other}}", ann, { fills })).toBe("Loved your talk. 20% off {{other}}");
  expect(fill("Hi {{first_name}}", ann, { fills: { off: true } })).toBe("Hi {{first_name}}");
});
test("in HTML the words are escaped and tags stay as they are", () => {
  const sly = { ...bo, name: `<img src=x onerror=alert(1)> "B"` };
  const out = fill('<p title="{{first_name}}">Hi {{first_name}}</p><a href="https://x.test/?n={{first_name}}">Go</a>', sly, { html: true });
  expect(out).not.toContain("<img"); expect(out).toContain("&lt;img");
  expect(fill("<p>Hi {{&nbsp;first_name&nbsp;}} and {{<b>company</b>}}</p>", ann, { html: true })).toContain("Hi Ann-Marie and ");
  expect(fill("<style>.a{color:red}</style><p>Hi [First Name]</p>", ann, { html: true })).toBe("<style>.a{color:red}</style><p>Hi Ann-Marie</p>");
});
test("a reader is told where they work only when the test names their company", () => {
  expect(usesCompany(["Hi {{first_name}}"])).toBe(false);
  expect(usesCompany([undefined, "At [Company Name]"])).toBe(true);
});
test("the sender's own blanks never get the reader's name or job (E3)", () => {
  expect(kinds("{{sender.name}} {{organization.name}} {{product.name}} {{sender.company}} {{my_name}} [Your Name] [Position] [Job Title] [Role] [Client Name]").map((k) => k[1]))
    .toEqual(["sender", "own", "own", "own", "sender", "sender", "own", "own", "own", "company"]);
  expect(kinds("{{user.first_name}} {{owner.name}}").map((k) => k[1])).toEqual(["first", "sender"]);
  expect(kinds("{{person.first_name}} {{contact.firstname}} {{title}} {{job_title}} {{company.name}}").map((k) => k[1])).toEqual(["first", "first", "job", "job", "company"]);
  expect(fill("Best, {{sender.name}}", ann, { sender: "Sam Lee" })).toBe("Best, Sam Lee");
  expect(fill("Best, {{sender.first_name}}", ann, { sender: "Sam Lee" })).toBe("Best, Sam");
});
test("a blank nobody has words for stays where it is, rather than leaving a hole (E3)", () => {
  expect(fill("For the [Position] role, {{icebreaker}}", ann)).toBe("For the [Position] role, {{icebreaker}}");
  expect(unfilled("For the [Position] role, {{icebreaker}}, {{first_name}}, {{offer|a gift}}", {})).toEqual(["[Position]", "{{icebreaker}}"]);
  expect(unfilled("{{icebreaker}} [Position]", { each: { "{{icebreaker}}": { ann: "x" } }, all: { "[Position]": "Designer" } })).toEqual([]);
});
test("what a sending tool puts in for itself is there when the reader gets it (E6)", () => {
  const year = String(new Date().getFullYear());
  expect(fill("© {{current_year}} Lark, *|LIST:ADDRESS|*. {{unsubscribe_link}} or %unsubscribe_url%", ann)).toBe(`© ${year} Lark, 100 Main Street. Unsubscribe or Unsubscribe`);
  expect(fill('<a href="{{ unsubscribe_url }}">Leave</a><p>*|CURRENT_YEAR|*</p>', ann, { html: true })).toBe(`<a href="https://example.com/unsubscribe">Leave</a><p>${year}</p>`);
  expect(fill("{% if first_name %}Hi {{first_name}}{% else %}Hi there{% endif %}! {{#if city}}In {{city}}{{else}}Hello{{/if}}", ann)).toBe("Hi Ann-Marie! In Cork");
  expect(["Hi", "Hello"]).toContain(fill("{{RANDOM | Hi | Hello}}", ann));
  expect(blanksIn("{{current_year}} {{unsubscribe_link}} {{RANDOM | Hi | Hello}} {% if first_name %}{% endif %}")).toEqual([]);
  expect(varies("{{RANDOM | Hi | Hello}}") && varies("Bye {{unsubscribe_link}}")).toBe(true);
});
test("an email that was sent to someone is addressed to each reader (E7)", () => {
  const to = "Sarah Miles", t = readdress("Hi Sarah, Sarah Miles and Sarahs. SARAH", to);
  expect(fill(t, ann)).toBe("Hi Ann-Marie, Ann-Marie O’Neil and Sarahs. SARAH");
  expect(fill(readdress('<p title="Sarah">Dear Sarah</p>', to, true), ann, { html: true })).toBe('<p title="Sarah">Dear Ann-Marie</p>');
  for (const none of ["", "you", "me@x.test", "Al", "The Lark Team", "info"]) expect([none, readdress("Hi Al, info for The team", none)]).toEqual([none, "Hi Al, info for The team"]);
});
