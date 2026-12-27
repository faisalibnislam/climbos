// The neutral list a buyer in a battle starts from.
import { CHOICES, CHOICE_PATH, namesOf, type BattleSite } from "@climbos/engine";
import { describe, expect, test } from "vitest";
import { choicesScene, SCENE_URL } from "./index.ts";

const site = (id: string, name: string, url: string, own = false): BattleSite => ({ id, name, url, own });
const SITES = [site("own-1", "Larkfield", "https://www.larkfield.example/", true), site("rival-1", "Mill & Lane <b>Best</b>", "https://milllane.example/uk/?ref=ad#top"), site("rival-2", "", "https://xn--bcker-gra.de")];
const text = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<title>.*?<\/title>/s, "").replace(/<[^>]+>/g, "\n").split("\n").map((t) => t.trim()).filter(Boolean);

describe("the list of a battle", () => {
  test("has each name and the address as people see it, in the buyer's order, and nothing else", () => {
    const { html, files } = choicesScene(SITES);
    expect(text(html)).toEqual(["Your list", "Larkfield", "larkfield.example", "Mill &amp; Lane &lt;b&gt;Best&lt;/b&gt;", "milllane.example/uk", "bäcker.de"]);
    expect(text(choicesScene([...SITES].reverse()).html).slice(1, 2)).toEqual(["bäcker.de"]);
    // No picture, no script, no number, and no page of its own behind a name: the host opens the website there.
    expect([files.size, /<img|<script|<ol|counter|decimal/.test(html)]).toEqual([0, false]);
    expect([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual([1, 2, 3].map((n) => `${CHOICE_PATH}${n}`));
    expect(SCENE_URL).toBe(CHOICES);
  });
  test("says nowhere whose is whose: swapping it changes nothing", () => {
    const { html } = choicesScene(SITES);
    expect(html).not.toMatch(/own-1|rival|\bown\b|yours|competitor/i);
    expect(choicesScene(SITES.map((s, n) => ({ ...s, id: String(n), own: n === 1 }))).html).toBe(html);
  });
  test("shows names only once any address is private or a bare number, or it would give away whose that one is", () => {
    for (const url of ["http://localhost:3000/", "http://192.168.1.4/", "http://shop.local/", "https://93.184.216.34/", "http://[2001:db8::1]/"]) {
      const { html } = choicesScene([site("own-1", "Larkfield", url, true), site("rival-1", "Quillbeck", "https://quillbeck.example/shop")]);
      expect([url, text(html)]).toEqual([url, ["Your list", "Larkfield", "Quillbeck"]]);
    }
  });
  test("every row looks alike, however long its words are, and calls a website what the buyer is asked for", () => {
    const long = [...SITES.slice(0, 2), site("x", "Bread ".repeat(60), `https://long.example/${"a".repeat(300)}`), site("y", "Larkfield", "https://larkfield.shop/")], { html } = choicesScene(long), rows = html.match(/<li>.*?<\/li>/gs)!;
    expect(new Set(rows.map((r) => r.replace(/href="[^"]+"/, "").replace(/>[^<]+</g, "><"))).size).toBe(1);
    // Two of one name can be told apart, on the list and when the choice is asked for.
    expect(text(html)).toEqual(expect.arrayContaining(["Larkfield (larkfield.example)", "Larkfield (larkfield.shop)"]));
    expect([...namesOf(long).values()].slice(0, 1)).toEqual(["Larkfield (larkfield.example)"]);
  });
});
