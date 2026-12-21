// Testing an audience study again: a page study keeps its page and its brand's website.
import { expect, test } from "vitest";
import type { Setup } from "@climbos/engine";
import { studyAgain } from "./study";

const setup = (over: Partial<Setup> = {}) => ({ url: "https://shop.com/", mode: "motivation", task: "", devices: "mixed", personas: [{ id: "p1" }, { id: "p2" }], signedIn: false, spendLimit: 5, ...over }) as unknown as Setup;
const study = { host: "shop.com", audiences: [{ set: "a" }, { set: "b" }] };

test("a page study is tested again as the same page, for the brand's website", () => {
  const s = setup({ url: "https://scene.climbos.invalid/", subject: { type: "page", title: "Menu", text: "Soups", files: [], fields: {} } });
  expect(studyAgain(study, [{ set: "a", setup: s }, { set: "b", setup: s }])).toMatchObject({ type: "page", address: "https://shop.com", subject: { type: "page", title: "Menu", text: "Soups" }, sets: ["a", "b"], counts: { a: 2, b: 2 } });
});

test("a website study is tested again as before", () => {
  const d = studyAgain(study, [{ set: "a", setup: setup() }]);
  expect(d).toMatchObject({ address: "https://shop.com/", sets: ["a", "b"] });
  expect(d.subject).toBeUndefined();
  expect(d.type).toBeUndefined();
});
