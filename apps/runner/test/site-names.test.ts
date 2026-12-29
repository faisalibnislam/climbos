// What was measured in a saved copy, as a report says it: with the website's own addresses, and without the names the copy gave to things.
import { NOTHING_ONCE } from "@climbos/engine";
import { copyScene, NOTHING, type SavedCopy } from "@climbos/scenes";
import { describe, expect, test } from "vitest";
import { siteNames } from "../src/site-names.ts";

const file = (path: string, mime: string) => ({ path, mime, bytes: new TextEncoder().encode("x") }), HOME = "https://www.shop.example/";
const copyOf = (first = HOME): SavedCopy => ({ url: first, at: "2026-12-29T10:00:00.000Z", pages: [{ urls: [first], title: "Shop" }, { urls: [`${HOME}p/12`], title: "Mug" }], gone: [`${HOME}journal/first?from=home`, "https://social.example/shop", ...Array.from({ length: 11 }, (_, n) => `${HOME}old/${n}`)], files: [...[0, 1].flatMap((n) => [file(`/d/${n}`, "text/html"), file(`/m/${n}`, "text/html")]), file("/f/1.webp", "image/webp"), file("/f/2.jpg", "image/jpeg")] });
const names = (first?: string) => { const copy = copyOf(first); return siteNames(copy, copyScene(copy, "desktop").copy!); }, tell = names();
const example = (x: string, first?: string) => (first ? names(first) : tell)({ examples: [x] }).examples[0], place = (selector: string, snippet = "") => tell({ page: "https://scene.climbos.invalid/p/1", selector, snippet });

describe("addresses", () => {
  test("are the website's own, and another website's are whole", () => {
    expect(example("“Read more” to /gone/0")).toBe("“Read more” to /journal/first?from=home");
    expect(example("“Read more” to /p/1")).toBe("“Read more” to /p/12");
    expect(example("“Follow us” to /gone/1")).toBe("“Follow us” to https://social.example/shop");
    expect(place("a", '<a class="b" href="/p/1#sizes">Mug</a>')).toEqual({ page: `${HOME}p/12`, selector: "a", snippet: '<a class="b" href="/p/12#sizes">Mug</a>' });
    expect(tell([{ page: "https://scene.climbos.invalid/" }, { page: "https://scene.climbos.invalid/gone/1" }])).toEqual([{ page: HOME }, { page: "https://social.example/shop" }]);
    expect(place('nav > a[href="/gone/12"]').selector).toBe('nav > a[href="/old/10"]');
  });
  test("of the first page are its own too", () => {
    expect(example("“Read more” to /", `${HOME}en/start`)).toBe("“Read more” to /en/start");
    expect(example('<a href="/"><i></i></a>', `${HOME}en/start`)).toBe('<a href="/en/start"><i></i></a>');
    expect(example("“Read more” to /")).toBe("“Read more” to /");
  });
  test("that were cut off are left out, since half of one is another page's", () => {
    for (const end of ["/gone/1", "/gon", "/p/", "/f/2.j", "/", NOTHING.slice(0, 6)]) expect(example(`<a class="card" href="${end}`)).toBe('<a class="card" href="…');
    expect(example('<a href="/p/1" class="wide')).toBe('<a href="/p/12" class="wide');
  });
  test("in the website's own words stay", () => { expect(example("“See www.shop.example/p/1 or a/p/1”")).toBe("“See www.shop.example/p/1 or a/p/1”"); });
});
test("pictures have no name, and an example that was only one is left out", () => {
  expect(example("1.webp: 900 × 900, shown at 300 × 90")).toBe("A picture: 900 × 900, shown at 300 × 90");
  expect(example("2.jpg (“A mug”)")).toBe("A picture (“A mug”)");
  expect(tell({ examples: ["https://scene.climbos.invalid/f/1.webp", "“3.webp”"] }).examples).toEqual(["“3.webp”"]);
  expect(place('a > img[srcset$="1.webp 900w"]', '<img srcset="/f/1.webp 900w" alt=""><i style="background:url(&quot;/f/2.jpg&quot;)">')).toMatchObject({ selector: "a > img", snippet: '<img srcset="…" alt=""><i style="background:url(&quot;…&quot;)">' });
});
test("a link that only a script answers leads nowhere, whatever the copy calls it", () => {
  for (const name of [NOTHING, NOTHING_ONCE]) expect(place(`a[href="${name}"]`, `<a href="${name}">x</a>`)).toMatchObject({ selector: 'a[href="#"]', snippet: '<a href="#">x</a>' });
});
