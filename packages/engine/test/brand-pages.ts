// Every kind of page that carries a team's branding, made from sample results. The tests of brand-page.ts go through all of them.
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "../src/index.ts";
import { six } from "./battle-reports.ts";
import { pricing } from "./idea-reports.ts";
import { film, novel } from "./reading-reports.ts";

export const website = (raw as unknown as { run: E.Run }).run;
const one = E.completed(website)[0]!, host = "https://scene.climbos.invalid", { subject: _s, confirm: _c, ...site } = website.setup;
const social: E.Subject = { type: "socialAd", title: "", text: "Your bike, fixed at your door.", files: [], fields: { feed: "photo", name: "Larkfield Bikes", headline: "Repairs from home", finalUrl: "https://larkfield.example/", seed: "one" } };
const search: E.Subject = { type: "searchAd", title: "bike repair", files: [], fields: { business: "Larkfield Bikes", finalUrl: "https://larkfield.example/", seed: "one", headlines: "Bike repair\nAt your door\nOpen now", descriptions: "A mechanic within the day.\nFixed prices" } };
const ten = { ...site, mode: "motivation", devices: "mixed", personas: E.personas.slice(0, 10) } as E.Setup;
const step = (url: string, comment: string): E.Step => ({ ...one.steps[0]!, stoppedAt: undefined, scrolled: 0, nothingHappened: false, url, pageTitle: "", act: { ...one.steps[0]!.act, comment } });
const played = (setup: E.Setup, at: string, went: (n: number) => string[]): E.Run => ({ ...website, setup, confirm: undefined, audit: undefined, visits: E.everyVisit(setup).map((v, n) => ({ ...one, reachedAt: undefined, onScreen: undefined, leaveReason: "satisfied", situation: v.situation, id: v.id, persona: v.persona, device: v.device, steps: went(n).map((p, i) => ({ ...step(at + p, `Thought ${n + 1}`), index: i })), interview: { ...one.interview!, noticed: true } })) });
const ad = (subject: E.Subject, to: string) => played({ ...ten, url: `${host}/`, subject }, host, (n) => (n % 3 ? ["/"] : ["/", to]));
const after = (a: E.Run) => played(E.campaignSetup({ ...ten, url: "https://www.larkfield.example/" }, a), "https://larkfield.example", () => ["/"]);

const point = (x: object = {}) => ({ kind: "change", title: "Say who it is for", why: "Nobody can tell", do: "Name walkers in the headline", quote: "Outerwear, reimagined.", screen: "", effort: "hour", ...x }) as E.CriticPoint;
export const review: E.Review = {
  title: "Shop", ask: { kind: "page", url: "https://shop.example/" }, material: { title: "Shop", url: "https://www.shop.example/", text: "Outerwear, reimagined.\nJackets for walkers, from $289.", shots: [{ id: "S1", device: "desktop" } as E.Shot] }, seats: ["copy", "brand"], date: Date.UTC(2027, 0, 11),
  takes: [{ critic: "copy", verdict: "The offer is clear and the reader isn’t.", first: "Name the reader.", points: [point(), point({ kind: "keep", title: "The price is on the first screen" })] }, { critic: "brand", verdict: "It could be any shop.", first: "Show the maker.", points: [point({ title: "Show who makes them" })] }],
  verdict: { do_first: "Name the reader in the headline", why: "Both say so.", rests_on: ["copy 1"], next: ["Show who makes them"], disagreements: [{ topic: "The price", first: { critic: "copy", says: "Keep it on top." }, second: { critic: "brand", says: "Move it down." }, settles: "A test with both." }], agree: [{ what: "The pictures are good", critics: ["copy", "brand"] }], watch: "Don’t lose the price." } as unknown as E.Advice,
};
const face = (id: string) => `data:image/webp;base64,${id}`, picture = (name: string) => (name ? `data:image/jpeg;base64,${name}` : ""), other = { ...website, date: "2026-08-02T09:00:00Z" } as E.Run;

export const PAGES: Record<string, (brand: E.Brand | null) => string> = {
  report: (brand) => E.reportHtml(website, { brand, face, picture, previous: other }),
  parts: (brand) => E.reportHtml(website, { brand, face, picture, parts: ["findings", "visitors"], fromAd: true }),
  pdf: (brand) => E.reportHtml(website, { brand, face, picture, previous: other, pdf: true }),
  quick: (brand) => E.reportHtml({ ...website, setup: { ...website.setup, quick: true } }, { brand, face, picture }),
  battle: (brand) => E.reportHtml(six(), { brand, face, picture }),
  novel: (brand) => E.reportHtml(novel().run, { brand, face, picture }),
  film: (brand) => E.reportHtml(film().run, { brand, face, picture }),
  pricing: (brand) => E.reportHtml(pricing().run, { brand, face, picture }),
  slides: (brand) => E.slidesHtml(website, { brand, face, picture, fromAd: true }),
  battleSlides: (brand) => E.slidesHtml(six(), { brand, face, picture }),
  comparison: (brand) => E.versusHtml(website, other, "versions", { brand, face }),
  comparisonOfThree: (brand) => E.versusHtml(website, other, "versions", { brand, face, more: [website] }),
  journey: (brand) => { const a = ad(search, "/ad/own"); return E.journeyHtml(a, after(a), { host: "larkfield.example", brand, face }); },
  campaign: (brand) => { const a = ad(social, "/ad/own"); return E.campaignHtml(a, after(a), null, { host: "larkfield.example", brand, face }); },
  access: (brand) => E.accessHtml(website, brand),
  review: (brand) => E.criticsHtml(review, { brand, face, picture }),
  reviewPdf: (brand) => E.criticsHtml(review, { brand, face, picture, pdf: true }),
};
