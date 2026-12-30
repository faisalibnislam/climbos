// Made-up reviews by the Design council for the tests of its screens, and what the pretend server answers when a test says nothing else.
import type { CouncilPoint, MemberId, Seen } from "@climbos/engine/council-parts";
import type { CouncilRow, StoredCouncil } from "./council-list";

export const spot = { x: 0.1, y: 0.4, w: 0.2, h: 0.05 };
export const councilPoint = (x: Partial<CouncilPoint> = {}): CouncilPoint => ({ kind: "change", rank: "hinders", title: "The button is vague", seen: "It says “Start now”.", matters: "People may wonder what starts.", do: "Write “See the candles”.", check: "Ask two people what happens next.", shot: "S1", spot, quote: "Start now", taste: false, ...x });
export const shot = (id: string, x: Partial<Seen> = {}): Seen => ({ id, device: "desktop", width: 1280, height: 800, at: "top", ...x });
const about = { who: "People who buy a present", task: "Buy a candle" };
/** Five points in the order ui 2, web 1, ui 3, web 2 and product 1; one of them about a whole picture and one in two places. */
export const council = (x: Partial<StoredCouncil> = {}): StoredCouncil => ({
  uuid: "c1", title: "ember.example", status: "done", error: null, date: Date.UTC(2026, 11, 30), by: "Ann", host: "ember.example", project: "ember.example", mayDelete: true,
  ask: { kind: "page", url: "https://ember.example/", about, freedom: "keep" }, members: ["product", "ui", "web"],
  takes: [
    { member: "product", verdict: "People find the shelf late.", points: [councilPoint({ title: "The shelf comes late", rank: "polish", shot: "S2", also: [{ shot: "S1", spot: { ...spot, y: 0.8 } }] })], unsure: "Whether the basket keeps its candles." },
    { member: "ui", verdict: "Nearly there.", points: [councilPoint({ kind: "keep", title: "The first line works", do: "Leave its size." }), councilPoint({ rank: "blocks", title: "The price can’t be read" }), councilPoint({ title: "Two buttons look alike" })] },
    { member: "web", verdict: "It says what it is.", points: [councilPoint({ title: "Same spot, another fault" }), councilPoint({ title: "The menu hides the shop", shot: "S2", spot: null, quote: "", taste: true })] },
  ],
  advice: { verdict: "revise", do_first: "Make the price readable", why: "Nobody buys what they can’t price.", ranked: ["ui 2", "web 1", "ui 3", "web 2", "product 1"], same: { "ui 2": ["web 1"] }, disagreements: [{ topic: "One button or two", first: { member: "ui", says: "One is enough." }, second: { member: "web", says: "Two help." }, decided: "One goes first." }], agree: [{ what: "The first line is clear", members: ["ui", "web"] }], open: ["Does the basket hold?"], bolder: [], aside: [] },
  clash: { topic: "One button or two", first: { member: "ui", says: "One is enough." }, second: { member: "web", says: "Two help." } }, replies: [{ member: "web", moved: true, says: "Fair, one." }], compared: null,
  material: { title: "Ember", url: "https://ember.example/", text: "Start now", shots: [shot("S1"), shot("S2", { device: "phone", width: 375, height: 812, at: "menu" }), shot("S3", { at: "down" })] }, shots: ["S1", "S2", "S3"], now: null, follows: null, marks: {}, useful: {}, questions: [], share: null, ...x,
});
export const councilRow = (x: Partial<CouncilRow> = {}): CouncilRow => ({ uuid: "c1", title: "ember.example", kind: "page", host: "ember.example", project: "ember.example", status: "done", members: ["product", "ui", "web"] as MemberId[], answered: 3, verdict: "revise", first: "Make the price readable", points: { of: 5, done: 0, later: 0, no: 0 }, by: "Ann", createdAt: Date.UTC(2026, 11, 30), mayDelete: true, ...x });

/** What every screen of the council asks, answered with nothing special. */
export const usual: Record<string, (a: Record<string, never>) => unknown> = {
  "council.list": () => ({ reviews: [], cursor: null }), "council.cost": () => ({ credits: 52, seconds: [150, 260] }), "council.askCost": () => ({ credits: 3 }), "council.fix": () => ({ text: "# Fix one point" }), "council.start": (a) => ({ uuid: (a as unknown as { uuid: string }).uuid }), "council.next": (a) => ({ uuid: (a as unknown as { next: string }).next }),
  "projects.names": () => ({ names: [{ host: "~abcdefghijkl", name: "Spring sale" }], last: { any: null, types: [] } }), "projects.list": () => [], "credits.balance": () => ({ balance: 10_000_000, held: 0 }), "teams.get": () => ({ pays: "credit", branding: null, people: [{ id: "u1", name: "Ann", email: "ann@a.example", you: true }, { id: "u2", name: "Bob", email: "bob@a.example", you: false }] }), "briefs.get": () => ({ brief: {} }),
};
