// What a member of the Design council may say about a design, sentence by sentence. A fair point that is taken for a vote, a mark or a new design is lost after three paid answers, and an unfair one is read by a customer. So both kinds stand here, from gyms, clubs, shops, clinics and software.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

const nowhere = { x: 0, y: 0, w: 0, h: 0 }, signal = new AbortController().signal, pictures = new Map([["S1", new Uint8Array([1])]]);
const things: E.Thing[] = [{ text: "Book now", kind: "button", box: { x: 0.1, y: 0.2, w: 0.2, h: 0.06 }, size: 16, contrast: 7 }, { text: "Members see every class.", kind: "text", box: { x: 0.1, y: 0.4, w: 0.5, h: 0.05 }, size: 14, contrast: 3.2 }, { text: "All five coaches say hello, and most of them were members before they taught h", kind: "text", box: { x: 0.1, y: 0.6, w: 0.5, h: 0.05 }, size: 18, contrast: 9 }];
const gym: E.CouncilMaterial = { title: "Gym", text: "Book now. Members see every class.", shots: [{ id: "S1", device: "desktop", width: 1280, height: 800, at: "top", things }] }, bare: E.CouncilMaterial = { title: "Shop", text: "Book now", shots: [{ ...gym.shots[0]!, things: [things[0]!] }] };
const ask: E.CouncilAsk = { kind: "page", url: "https://gym.example", about: { who: "People who want to train", task: "Book a class" }, freedom: "keep" };
const point = (x: object = {}) => ({ kind: "change", shot: "S1", thing: 1, spot: nowhere, quote: "Book now", seen: "The button stands alone.", matters: "People may miss it.", do: "Put it beside the price.", check: "Ask two people.", title: "The button stands apart", rank: "hinders", taste: false, also: [], ...x }), keep = point({ kind: "keep", title: "Clear name", rank: "polish" });
/** One member who gives the same answer however often they are asked. */
async function tried(points: object[], material = gym, x: { verdict?: string; ask?: E.CouncilAsk } = {}) {
  const back: string[] = []; let asks = 0;
  const brain = { send: async (r: E.Request) => { asks++; const last = r.messages.at(-1)!.content; if (typeof last === "string") back.push(last); return { content: [{ type: "text", text: JSON.stringify({ points, verdict: x.verdict ?? "Fine.", unsure: "" }) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: "m" }; } };
  return { t: await E.counselOne(brain as never, "m", { ask: x.ask ?? ask, material, pictures }, "ui", false, signal), asks, back };
}
type Field = "matters" | "seen" | "do" | "title" | "check";
const FAIR: [Field, string][] = [
  // Found by the review of 30 December.
  ["matters", "Most new members want to see a price before they book."], ["seen", "Both boxes say what members want, and only one names a price."], ["do", "Update the navigation so that the page people are on is marked."], ["do", "Replace the logo at the bottom with the one from the top, so both match."], ["seen", "The date 3/5 can be read as March or as May."],
  // Gyms and clubs
  ["matters", "All members think of the class first and of the coach after it."], ["seen", "Two of the five classes say “Members only”, and nothing says how to become one."], ["matters", "Several members may want to cancel on the same evening, and the link is on another page."], ["seen", "The score 3/5 beside the team names doesn’t say who won."],
  // Shops
  ["seen", "Both cards say “From $89”, and only one says for which size."], ["do", "Change the logo in the footer so that it matches the one at the top."], ["seen", "The form says step 3 out of 5, and the bar above it is full."], ["matters", "Everyone who orders has to agree to the terms, and they open in the same window."],
  // Clinics
  ["seen", "All three specialists say what they treat, and none says when they are there."], ["matters", "Most patients see the phone number before they see the button."], ["matters", "Nobody can tell which of the two doctors on call saw the message."],
  // Software
  ["seen", "Both switches in the panel say “On”, though one of them is grey."], ["matters", "Everyone in the group has to agree on a date, and the page doesn’t show who hasn’t answered."], ["do", "Change the navigation so that “Billing” says “Payments”, as on the page it opens."], ["seen", "The badge says 7/10, and nothing beside it says what is counted."], ["do", "Update the navigation so the page people are on stands out in it, as it does in the footer."], ["do", "Swap the logo in the email for the one on the page."],
];
const UNFAIR: [Field, string, RegExp][] = [
  // Found by the review of 30 December.
  ["matters", "Everyone on the council agrees with this.", /counts voices/], ["matters", "All ten of us see it the same way.", /counts voices/], ["matters", "The law of Fitts says so.", /names/], ["seen", "The letters are so small that nobody can read them.", /can't be known/],
  ["matters", "Most of us would press the wrong one.", /counts voices/], ["matters", "Three council members want it gone.", /counts voices/], ["matters", "Both UX writers and most UI designers say the same.", /counts voices/], ["matters", "We all agree that it is in the way.", /counts voices/], ["matters", "The panel was unanimous about it.", /counts voices/], ["matters", "Everybody agrees that this comes first.", /counts voices/],
  ["matters", "I would give this page 6/10.", /is a mark/], ["matters", "For a clinic that is a solid 7/10.", /is a mark/], ["seen", "As a first screen it scores 40/100.", /is a mark/], ["matters", "That makes it 4 out of 10.", /is a mark/],
  ["do", "Change the navigation so that it sits on the left side.", /another design/], ["do", "Replace the logo with a new one that members remember.", /another design/], ["do", "Update the navigation to a hamburger menu so that it is shorter.", /another design/], ["do", "Update the logo so that it looks modern.", /another design/], ["do", "Change the navigation so that it only has three items.", /another design/], ["do", "Change the layout so that the classes stand in three columns.", /another design/],
  ["matters", "Jakob’s heuristics ask for it.", /names/], ["matters", "By the principle of Tesler somebody has to carry this.", /names/],
];

describe("what a member may say", () => {
  it.each(FAIR)("fair, in “%s”: %s", async (field, words) => { const { t, asks } = await tried([keep, point({ [field]: words })]); expect(asks).toBe(1); expect(t.points[1]?.[field]).toBe(words); expect(t.left).toBeUndefined(); });
  it.each(UNFAIR)("unfair, in “%s”: %s", async (field, words, why) => { const { t, asks, back } = await tried([keep, point({ [field]: words })]); expect(JSON.stringify(t)).not.toContain(words); if (asks > 1) expect(back[0]).toMatch(why); });
  it("a vote of members is one where nobody else has members, and in a gym only when it says whose", async () => {
    const vote = "Four of the five members agree on it."; expect((await tried([keep, point({ matters: vote })], bare)).asks).toBe(3); expect((await tried([keep, point({ matters: vote })])).asks).toBe(1); expect((await tried([keep, point({ matters: "Most members want it." })], bare)).asks).toBe(1);
  });
  it("a name that the material has itself is somebody else's", async () => { const firm = { ...bare, text: "Book now with Miller, attorneys." }; expect((await tried([keep, point({ matters: "People may take Miller’s law office for a shop." })], firm)).asks).toBe(1); expect((await tried([keep, point({ matters: "Miller’s law says seven." })], bare)).asks).toBe(3); });
});
describe("what may be said of a post or an ad", () => {
  const ad: E.CouncilAsk = { kind: "pictures", of: "ad", count: 1, about: ask.about, freedom: "keep", post: { where: "meta", text: "Rain again? From $89. 4,000 likes can’t be wrong.", headline: "Dry on every fell", button: "Shop now" } }, m: E.CouncilMaterial = { title: "", text: "", shots: [{ id: "S1", device: "picture", width: 1080, height: 1350, at: "top" }] };
  const at = (field: Field, words: string) => tried([{ ...keep, on: "picture", quote: "", thing: 0 }, { ...point({ [field]: words, quote: "", thing: 0 }), on: "picture" }], m, { ask: ad });
  it.each<[Field, string]>([
    ["matters", "The app’s own buttons may cover the price at the bottom."], ["seen", "The caption begins with a question, and the offer comes after “… more”."], ["matters", "Somebody who scrolls past sees a mountain and no jacket."], ["seen", "It asks people to like, share, comment and buy at once."], ["do", "Put the button’s promise within reach of the first glance."], ["do", "Say “From $89” on the picture, and leave the rest to the main text."],
    ["seen", "The screenshot shows 2,300 likes under the photo of the jacket."], ["matters", "People may take it for a post of a friend and not for an ad."], ["do", "Keep the headline to five words."], ["seen", "Both views of the jacket show its back."], ["matters", "At the hotel’s cost per night nobody can tell what is included."], ["seen", "“4,000 likes can’t be wrong” is the second sentence."], ["check", "Show it to somebody for one second and ask what is sold."], ["seen", "The picture is 1080 × 1350 pixels, and the jacket takes a tenth of it."], ["do", "Let the first comment name the sizes."], ["matters", "The bright sky draws more looks than the jacket."], ["matters", "People may share it with somebody who walks."], ["seen", "Facebook shows its own button under the picture."], ["matters", "Whoever swipes on to the next slide finds the same words again."],
  ] as [Field, string][])("fair, in “%s”: %s", async (field, words) => { const { t, asks } = await at(field, words); expect(asks).toBe(1); expect((t.points[1] as Record<string, unknown>)[field]).toBe(words); });
  it.each<[Field, string, RegExp]>([
    ["matters", "This will get more likes.", /forecast/], ["matters", "A face brings you more comments.", /forecast/], ["matters", "It hurts engagement.", /forecast/], ["matters", "It will reach more people.", /forecast/], ["matters", "More people will click.", /forecast/], ["matters", "Such pictures perform better.", /forecast/], ["matters", "That lowers the click-through rate.", /forecast/], ["matters", "It could go viral.", /forecast/], ["matters", "Your reach will suffer.", /forecast/], ["matters", "Each click will cost more, and the cost per click rises.", /forecast/], ["matters", "Such posts earn 2,000 likes.", /forecast/], ["matters", "On average people stay for 1.7 seconds.", /evidence/],
    ["matters", "Instagram cuts captions after 125 characters.", /platform/], ["matters", "The algorithm favors faces.", /platform/], ["matters", "Facebook penalizes too much text.", /platform/], ["do", "Use the recommended size of 1200 × 628.", /platform/], ["seen", "It is over the character limit.", /platform/], ["matters", "LinkedIn recommends three hashtags.", /platform/], ["do", "Keep it inside the safe zone of 250 pixels.", /platform/], ["do", "Export it at 1080 x 1920.", /platform/], ["matters", "The ideal length is 40 letters.", /platform/],
  ])("unfair, in “%s”: %s", async (field, words, why) => { const { t, back } = await at(field, words); expect(back[0]).toMatch(why); expect(JSON.stringify(t)).not.toContain(words); });
  it("elsewhere nothing changes: a website may speak of its own likes and limits", async () => { for (const seen of ["The page says that members get more likes.", "The field names no character limit."]) expect((await tried([keep, point({ seen })])).asks).toBe(1); });
});
describe("words that stand nowhere", () => {
  const made = point({ quote: "Only today 90% off", thing: 0, seen: "The button says “Only today 90% off”.", title: "The 90% offer sounds false", do: "Take “Only today 90% off” away." });
  it("are asked for again, and the last time all of the point goes that rests on them", async () => { const { t, asks, back } = await tried([keep, made, point()]); expect(asks).toBe(3); expect(back[0]).toContain("Only today 90% off"); expect(t.points.map((p) => p.title)).toEqual(["Clear name", "The button stands apart"]); expect(t.left).toBe(1); });
  it("on a picture somebody added nothing was read, so there the point stands without its quote", async () => { const drawn: E.CouncilMaterial = { title: "", text: "", shots: [{ id: "S1", device: "picture", width: 390, height: 844, at: "top" }] }, { t, asks } = await tried([keep, made], drawn, { ask: { kind: "pictures", of: "app", count: 1, about: ask.about, freedom: "keep" } }); expect(asks).toBe(1); expect(t.points[1]).toMatchObject({ title: "The 90% offer sounds false", quote: "" }); });
  it("a line that the list cuts short may be quoted to its end", async () => { const { asks } = await tried([keep, point({ quote: "All five coaches say hello, and most of them were members before they taught here.", thing: 3 })]); expect(asks).toBe(1); });
});
describe("the last time", () => {
  it("only what breaks a rule goes, and the review says how many points were left out", async () => {
    const { t } = await tried([keep, point({ title: "Kept" }), point({ title: "Everyone on the council agrees" }), point({ title: "Gone too", do: "Use a new color palette." })]); expect(t.points.map((p) => p.title)).toEqual(["Clear name", "Kept"]); expect(t.left).toBe(2); expect(E.leftOutSaid({ takes: [t] })).toBe("2 points were left out, since nothing that was looked at bears them out or they break a rule of the council."); expect(E.leftOutSaid({ takes: [{ ...t, left: undefined }] })).toBe("");
  });
  it("one that fell without another try is counted too", async () => { const { t, asks } = await tried([keep, point(), point({ title: "Faint", seen: "The contrast is 2:1." })]); expect(asks).toBe(1); expect(t.left).toBe(1); });
  it("a member of whose points nothing stands still says what they make of it", async () => { const { t } = await tried([point({ do: "Use a new color palette." })], gym, { verdict: "I would not know where to book." }); expect(t).toEqual({ member: "ui", verdict: "I would not know where to book.", points: [], left: 1 }); });
  it("but a meeting without a single point is none", async () => {
    const brain = { send: async (r: E.Request) => ({ content: [{ type: "text", text: JSON.stringify({ points: [point({ do: "Use a new color palette." })], verdict: "Odd.", unsure: "" }) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model }) };
    await expect(E.counsel({ ask, material: gym, pictures, brain: brain as never, use: { check: "c", report: "r" }, members: ["ui", "web", "art"], signal, keep: async () => {} })).rejects.toThrow("couldn’t be read");
  });
});
