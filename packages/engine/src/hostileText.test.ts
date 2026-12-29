// Text from strangers, of the largest size it can have, made to be slow. Each of these took from two seconds to minutes with the patterns that were here before; now a text is read once.
import { expect, test } from "vitest";
import { blanksIn, cutOut, fill, KINDS, linksToCheck, readdress, robotsAllow, robotsVerdict, scenePath, tagsOf, varies, withoutElements, withoutTags, personas } from "./index.ts";

const MB = 1024 * 1024, full = (s: string, n: number) => s.repeat(Math.ceil(n / s.length)).slice(0, n), p = personas[0]!;
/** The machines that run this can be busy, so the limit is far above what it takes, and far below what it took. */
const quick = (name: string, work: () => unknown) => test(name, () => { const at = performance.now(); work(); expect(performance.now() - at).toBeLessThan(1500); });

quick("the space inside an unfinished blank", () => { for (const s of ["{{", "*|", "<<a"]) for (const gap of [" ", "\t", "\n"]) expect(blanksIn(s + full(gap, 2 * MB))).toEqual([]); });
quick("a blank at every place of a text", () => { expect(blanksIn(full("[Ab] ", 2 * MB))).toEqual([{ raw: "[Ab]", kind: "own", fallback: null }]); });
quick("conditions that never end", () => { for (const s of ["{% if a %} ", "{%- if %} {%- else %} ", "{{#if a}} {{else}} ", "{{#if ", "{% unsubscribe111", "<% unsubscribeunsubscribe"]) { const t = full(s, 300_000); expect(fill(t, p)).toBe(t); } });
quick("parts of a page that never end", () => { for (const s of ["<!--", "<style>", "<title", "<a ", "<a \""]) { const t = full(s, 500_000); expect([fill(t, p, { html: true }), readdress(t, "Ann Lee", true), varies(t, true)]).toEqual([t, t, false]); } });
quick("one long word inside a tag", () => { const t = `<a ${full("a", 500_000)}>`; expect(fill(t, p, { html: true })).toBe(t); });
quick("elements, comments and tags that never end", () => { for (const s of ["<style>", "<head", "<svg>", "<"]) expect(withoutElements(full(s, 2 * MB), "style|svg|head")).toHaveLength(2 * MB); expect(cutOut(full("/* ", MB), /\/\*/g, () => "\\*/")).toHaveLength(MB); expect(withoutTags(full("<", 2 * MB))).toHaveLength(2 * MB); });
quick("a robots.txt with a rule of many stars, with a very long line, and with every rule against a very long path", () => {
  expect(robotsAllow(`User-agent: *\nDisallow: /${full("*a", 400_000)}b`, `/${full("a", 5000)}`)).toBe(true);
  expect(robotsAllow(`User-agent: *\nDisallow: /a${full(" ", 400_000)}b`, "/")).toBe(true);
  expect(robotsAllow(`User-agent: *\nDisallow: /${full("a", 400_000)}`, "/")).toBe(true); // it was too large for a pattern, and that ended the test
  expect(robotsVerdict(`User-agent: *\n${full("Disallow: /*ab\n", 450_000)}`, "climbos", `/${full("a", 80_000)}`).allowed).toBe(true);
});
quick("slashes in the middle of an address", () => { const u = `https://a.example/${full("/", 200_000)}x`; expect(scenePath(u)).toHaveLength(200_002); expect(linksToCheck([{ href: u, text: "", nav: false }])).toHaveLength(1); });
quick("a pasted post without a space, and one in capitals", () => { expect(tagsOf(full("a", 100_000))).toEqual([]); expect(tagsOf(full("a.", 100_000))).toEqual([]); KINDS.socialPost!.checks({ type: "socialPost", title: "", text: full("P.O. ", 100_000), fields: {}, files: [] } as never); });
quick("a job post of nothing but sums", () => { KINDS.jobPost!.checks({ type: "jobPost", title: "", text: full("$1", 400_000), fields: {}, files: [] } as never); });

test("what they read stays the same", () => {
  expect(blanksIn("{{ first_name }} {{\n a b }} *| FNAME |* <<Company >> {{ x | y }}").map((b) => b.raw)).toEqual(["{{ first_name }}", "{{\n a b }}", "*| FNAME |*", "<<Company >>", "{{ x | y }}"]);
  expect(blanksIn("  [Case study] a\nHi [Case study]\t[Offer]").map((b) => b.raw)).toEqual(["[Case study]", "[Offer]"]);
  expect(fill("{% if a %}A{% else %}B{% endif %}-{{#if b}}C{{/if}}-{%- if c -%}D{% elsif d %}E{% else %}F{%- endif -%}-{% if e %}G", p)).toBe("A-C-D-{% if e %}G");
  expect(fill("{% if a %}1{% if b %}2{% endif %}3{% endif %}", p)).toBe("1{% if b %}23{% endif %}");
  expect(fill("{% else %}x{% endif %}", p)).toBe("{% else %}x{% endif %}");
  expect(fill('<style>.a{{first_name}}</STYLE ><!-- {{first_name}} --><a title="{{first_name}}" x>{{first_name}}</a><style>{{first_name}}', { ...p, name: "Ann Lee" }, { html: true })).toBe('<style>.a{{first_name}}</STYLE ><!-- {{first_name}} --><a title="Ann" x>Ann</a><style>Ann');
  expect(withoutTags(withoutElements("a<style>b</style>c<STYLE>d</style ><b x='1'>e</b> < f <style>g", "style"))).toBe("ace g");
  expect(tagsOf("#one a.b/#no x..y.z/#no #two https://a.b/#no")).toEqual(["#one", "#two"]);
  expect([robotsAllow("User-agent: *\nDisallow: /a*c$\nAllow: /abc", "/abc"), robotsAllow("User-agent: *\nDisallow: /a*c$", "/abbc"), robotsAllow("User-agent: x\nDisallow: /", "/"), robotsAllow(null, "/")]).toEqual([false, false, true, true]);
});
