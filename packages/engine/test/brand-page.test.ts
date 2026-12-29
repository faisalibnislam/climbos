// A team's own look on everything it shares. A team that never set one gets the pages it got before there was a look, byte for byte.
import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import * as E from "../src/index.ts";
import { PAGES } from "./brand-pages.ts";

const brand: E.Brand = { company: "Airly & Co", color: "#ffe066", website: "airly.example", footer: "Airly, since 2019" }, LOGO = "data:image/png;base64,bG9nbw==";
const mark = (html: string) => createHash("sha256").update(html).digest("hex").slice(0, 16);

describe("a team without a look", () => {
  /** Without branding, with a color, with a logo, and with a color that is none. When one of these changes on purpose, its line here changes in the same commit. */
  const MARKS: Record<string, string> = {
    report: "66c32cf89cebd970 40f36d4adda18b44 6fec3ac6edbee711 3148dbaeed1d147d",
    parts: "7c2a8698dd9dda1f 2002ae2646d714d6 aa3fba39c0adf59e 1c56d611cb01f727",
    pdf: "6c1edc1798c6bd6d 33f70a80d13a336e 1ff4220a303056d3 277a1827a88d6364",
    quick: "21e979f38385c4c8 b47cee0f464c00a4 454ffa4aec6d3d21 ad6a7eb3d4e5c03d",
    battle: "aeb4c836af7b54bf 8e89986b14b2248f 9969c902b20692bf c5495e66d58d12fb",
    novel: "bf9a5a7cc8193a36 e1f67854ff474530 f39270167c2e952d 5f34515477c721a9",
    film: "369887fdbf30f01b d47622f41e9d5beb 90e38143687385f9 ca346f2048afb354",
    pricing: "ca8f8993360b96c9 8acb8807ab0e7ca0 b4aa77bb080ef64e 4e402b12a25fc685",
    slides: "8a0863c6c37c1831 0ad69fb7066f7186 7ae44a80025ec1dc e6d215ce8c3eb00e",
    battleSlides: "fd5b510b733631f3 7856e10cd73dc896 e02a28acb2d13ddf a64de33718192bf0",
    comparison: "4cef661d05800f5e b10933b9f7de6ace 7893886b15ef2774 7c92128fe1dfbbc9",
    comparisonOfThree: "1a0361f24737ef18 d529d549f577f5de ff1915ec41dc40d2 583e2b3e1ed0ce02",
    journey: "5100973d86ea6293 80455987cc516096 1a13c1a5a717b576 2c531abdc6813923",
    campaign: "d2743cd9a978f5ad 61785da803504fad 1a6acbe4edc1d363 ffdff6fbcda3442c",
    access: "8dabac2e18d078c7 4895e5ae1fde2ae2 79585a02ec2d44ef 9c5de82bfbc8d052",
    review: "1f05156a9705fb55 bf345dcd52081a4a 173a81bee6c08c26 3e8e94632c46ad3f",
    reviewPdf: "7dbf4d6b1f76324e 5c9cc0b3f9089468 d863536c81df8ebd e49d5829b691b5b9",
  };
  const all = [null, brand, { ...brand, logo: LOGO }, { ...brand, color: "blue", footer: "", website: "" }];
  test.each(Object.keys(PAGES))("gets today's page: %s", (name) => { expect(all.map((b) => mark(PAGES[name]!(b))).join(" ")).toBe(MARKS[name]); });
});
