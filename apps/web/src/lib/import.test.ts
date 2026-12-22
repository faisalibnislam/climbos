import { expect, test } from "vitest";
import { blank, type Draft, type DraftFile, type DraftSubject } from "@/screens/app";
import { asCampaign, partOf, withPart } from "@/screens/new-test-campaign";
import { pickType, subjectStart } from "@/screens/new-test-types";
import type { Taken } from "./connect";
import { importedOf, intoDraft, leftOver, originsToKeep, senderOf } from "./import";

const origin = { provider: "googleAds" as const, connection: "c1", account: "7770001111", item: "101" };
const taken = (o: Partial<Taken> = {}): Taken => ({ fields: {}, files: [], pictures: [], notes: [], origin, ...o });
const subject = (type: DraftSubject["type"], o: Partial<DraftSubject> = {}): DraftSubject => ({ type, title: "", text: "", files: [], ...o });
const at = (s: DraftSubject, address = "") => ({ ...blank(), type: s.type, subject: s, address });
const file = (id: string): DraftFile => ({ key: `k-${id}`, id, name: `${id}.eml`, mime: "message/rfc822", size: 1, progress: 1 });
const eml = (id: string) => ({ id, name: `${id}.eml`, mime: "message/rfc822", size: 9 });
const mail = (n: number) => ({ id: `m${n}`, subject: `Day ${n}`, from: "Mia Lark <mia@mail.larkfield.example>", at: n });

const ad = taken({ fields: { headlines: "Boots\nDry feet", descriptions: "Made to last.", finalUrl: "https://shop.example/boots?x=1", path1: "boots", path2: "" } });
test("a Page's post fills the text, its picture and the Page's name", () => {
  const from = { provider: "meta" as const, connection: "c1", account: "5001", item: "5001_3" };
  expect(intoDraft(at(subject("socialPost")), "socialPost", taken({ text: "New soles", fields: { name: "Larkfield Boots" }, origin: from }), [{ id: "p1", name: "p.jpg", mime: "image/jpeg", size: 5 }]).subject).toMatchObject({ text: "New soles", fields: { name: "Larkfield Boots" }, files: [{ id: "p1" }], origin: from });
});
test("a search ad fills its own fields and leaves what was typed elsewhere", () => {
  const part = intoDraft(at(subject("searchAd", { title: "winter boots", fields: { business: "Larkfield", path2: "sale", headlines: "Old" } })), "searchAd", ad, []);
  expect(part.subject).toMatchObject({ title: "winter boots", origin, fields: { business: "Larkfield", headlines: "Boots\nDry feet", descriptions: "Made to last.", finalUrl: "https://shop.example/boots?x=1", path1: "boots", path2: "sale" } });
});
test("the website comes from the address the ad opens, only when none is typed", () => {
  expect(intoDraft(at(subject("searchAd")), "searchAd", ad, []).address).toBe("https://shop.example");
  expect(intoDraft(at(subject("searchAd"), "larkfield.example"), "searchAd", ad, [])).not.toHaveProperty("address");
  expect(intoDraft(at(subject("searchAd")), "searchAd", taken(), [])).not.toHaveProperty("address");
});
test("a field the form doesn't know is left out", () => {
  const { subject: s } = intoDraft(at(subject("searchAd")), "searchAd", taken({ fields: { headlines: "A", resultsOf: "x", evil: "y", feed: "work" } }), []);
  expect(s!.fields).toEqual({ headlines: "A" });
});
test("a social ad gets its words, its name and its picture; a second import swaps the first one's picture and takes the first one's words with it", () => {
  const picture = (id: string) => ({ id, name: "p.jpg", mime: "image/jpeg", size: 5 }), own = { ...file("own"), name: "own.png", mime: "image/png" };
  const first = intoDraft(at(subject("socialAd", { files: [own] })), "socialAd", taken({ title: "Autumn", text: "Dry feet", fields: { headline: "Boots", button: "Shop now" } }), [picture("a1")]);
  expect(first.subject).toMatchObject({ title: "Autumn", text: "Dry feet", fields: { headline: "Boots", button: "Shop now" } });
  expect(first.subject!.files.map((f) => [f.id, f.progress])).toEqual([["own", 1], ["a1", 1]]);
  const second = intoDraft(at(first.subject!), "socialAd", taken({ title: "Other", fields: {} }), [picture("a2")]);
  expect(second.subject).toMatchObject({ title: "Other", text: "" }); expect(second.subject!.fields ?? {}).toEqual({});
  expect(second.subject!.files.map((f) => f.id)).toEqual(["own", "a2"]);
});
test("a second import leaves nothing of the first: words, display path and website", () => {
  const post = intoDraft(at(subject("socialPost", { fields: { feed: "work" } })), "socialPost", taken({ text: "New soles", fields: { name: "Larkfield" } }), []).subject!;
  expect(intoDraft(at(post), "socialPost", taken({ fields: { name: "Quiet Lamps" } }), []).subject).toMatchObject({ text: "", fields: { feed: "work", name: "Quiet Lamps" } });
  const first = intoDraft(at(subject("searchAd")), "searchAd", ad, []), d = { ...at(first.subject!), ...first }, again = intoDraft(d, "searchAd", taken({ fields: { headlines: "Lamps" } }), []);
  expect(again.subject!.fields).toEqual({ headlines: "Lamps" }); expect(again.address).toBe("");
  expect(intoDraft(d, "searchAd", taken({ fields: { headlines: "Lamps", finalUrl: "https://lamps.example/a" } }), []).address).toBe("https://lamps.example");
});
test("what the person typed or changed after an import stays where the next one has nothing", () => {
  const first = intoDraft(at(subject("searchAd", { fields: { business: "Mine" } })), "searchAd", ad, []), s = first.subject!;
  const again = intoDraft(at({ ...s, title: "winter boots", fields: { ...s.fields, path1: "sale" } }, "https://mine.example"), "searchAd", taken({ fields: { headlines: "Lamps" } }), []);
  expect(again.subject).toMatchObject({ title: "winter boots" }); expect(again.subject!.fields).toEqual({ business: "Mine", headlines: "Lamps", path1: "sale" }); expect(again).not.toHaveProperty("address");
  // What stayed is the person's from then on.
  expect(intoDraft(at(again.subject!), "searchAd", taken(), []).subject!.fields).toEqual({ business: "Mine", path1: "sale" });
});
test("so it is for emails, also when the first one's file was taken out, and typed words stay", () => {
  const first = intoDraft(at(subject("newsletter")), "newsletter", taken({ files: [eml("e1")] }), [], [mail(1)]), nameless = [{ id: "m9", subject: "No subject", from: "ann@gmail.com", at: 9 }], next = taken({ files: [eml("e2")] });
  const out = intoDraft({ ...at(first.subject!), ...first, subject: { ...first.subject!, files: [] } }, "newsletter", next, [], nameless);
  expect(out.subject).toMatchObject({ title: "", fields: { fromAddress: "ann@gmail.com" } }); expect(out.subject!.fields).not.toHaveProperty("fromName"); expect(out.address).toBe("");
  const typed = intoDraft(at({ ...first.subject!, title: "Mine", fields: { ...first.subject!.fields, preview: "Look", fromName: "Ann" } }), "newsletter", next, [], nameless);
  expect(typed.subject).toMatchObject({ title: "Mine", fields: { preview: "Look", fromName: "Ann", fromAddress: "ann@gmail.com" } });
});
test("another kind of test and back, or a campaign, brings nothing of an earlier import back", () => {
  const first = intoDraft(at(subject("searchAd")), "searchAd", ad, []), d = { ...at(first.subject!), ...first };
  const back = pickType(pickType(d, "newsletter"), "searchAd"), second = intoDraft(back, "searchAd", taken({ fields: { headlines: "Lamps" } }), []);
  expect(second.subject!.fields).toEqual({ headlines: "Lamps" }); expect(second.address).toBe("");
  const third = pickType(pickType({ ...back, ...second }, "newsletter"), "searchAd"); expect(third.subject!.fields).toEqual({ headlines: "Lamps" }); expect(third.address).toBe("");
  // In a campaign the emails don't touch what the ad filled, and the ad's next import still finds it.
  let c = withPart(asCampaign(blank()), "searchAd", intoDraft(asCampaign(blank()), "searchAd", ad, [])); c = withPart(c, "sequence", intoDraft(c, "sequence", taken({ files: [eml("e1")] }), [], [mail(1)]));
  expect(c.address).toBe("https://shop.example"); c = withPart(c, "searchAd", intoDraft(c, "searchAd", taken({ fields: { headlines: "Lamps", finalUrl: "https://lamps.example/a" } }), []));
  expect(partOf(c, "searchAd").subject.fields).toEqual({ headlines: "Lamps", finalUrl: "https://lamps.example/a" }); expect(c.address).toBe("https://lamps.example"); expect(partOf(c, "sequence").subject.files).toHaveLength(1);
});
test("a website an import filled goes with the next import of any kind, unless the person typed or changed it", () => {
  const boots = taken({ fields: { headlines: "Boots", finalUrl: "https://aaa.example/x" } }), news = taken({ files: [eml("e1")] }), from = (a: string) => [{ id: "m", subject: "Hello", from: a, at: 1 }];
  const ads = (d: Draft) => ({ ...d, ...intoDraft(d, "searchAd", boots, []) }), mails = (d: Draft, a = "mia@bbb.example") => ({ ...d, ...intoDraft(d, "newsletter", news, [], from(a)) });
  const one = ads(pickType(blank(), "searchAd")); expect(one.address).toBe("https://aaa.example");
  // Only looking at another kind changes nothing.
  const looked = pickType(one, "newsletter"); expect(looked.address).toBe("https://aaa.example");
  expect(mails(looked).address).toBe("https://bbb.example"); expect(mails(looked, "ann@gmail.com").address).toBe("");
  // The other way round, and once more.
  const two = ads(pickType(mails(pickType(blank(), "newsletter")), "searchAd")); expect(two.address).toBe("https://aaa.example"); expect(mails(pickType(two, "newsletter")).address).toBe("https://bbb.example");
  expect(mails({ ...looked, address: "https://mine.example" }).address).toBe("https://mine.example"); expect(mails({ ...pickType(blank(), "newsletter"), address: "mine.example" }).address).toBe("mine.example");
});
test("in a campaign only the ad's import takes the website out", () => {
  const more = (d: Draft, a: string) => withPart(d, "sequence", intoDraft(d, "sequence", taken({ files: [eml("e1")] }), [], [{ id: "m", subject: "Hello", from: a, at: 1 }]));
  const lamps = (d: Draft) => withPart(d, "searchAd", intoDraft(d, "searchAd", taken({ fields: { headlines: "Lamps", finalUrl: "https://lamps.example/a" } }), []));
  const first = more(asCampaign(blank()), "mia@bbb.example"); expect(first.address).toBe("https://bbb.example");
  expect(more(first, "mia@ccc.example").address).toBe("https://bbb.example"); expect(lamps(first).address).toBe("https://lamps.example"); expect(more(lamps(first), "ann@gmail.com").address).toBe("https://lamps.example");
});
test("what an import filled never leaves with the start", () => {
  const d = at(intoDraft(at(subject("socialPost", { fields: { feed: "work" } })), "socialPost", taken({ text: "New soles" }), []).subject!, "shop.example");
  expect(d.subject.filled).toMatchObject({ text: "New soles" }); expect(JSON.stringify(subjectStart(d))).not.toContain("filled");
});
test("an email replaces the one file and says who it is from", () => {
  const part = intoDraft(at(subject("newsletter", { files: [file("old")] })), "newsletter", taken({ files: [eml("e1")] }), [], [mail(1)]);
  expect(part.subject!.files.map((f) => f.id)).toEqual(["e1"]);
  expect(part).toMatchObject({ address: "https://larkfield.example", subject: { title: "Day 1", fields: { fromName: "Mia Lark", fromAddress: "mia@mail.larkfield.example" } } });
  // Typed words stay, but those of an earlier import go with that email.
  expect(intoDraft(at(subject("newsletter", { title: "Mine" })), "newsletter", taken({ files: [eml("e1")] }), [], [mail(1)]).subject!.title).toBe("Mine");
  expect(intoDraft(at(part.subject!), "newsletter", taken({ files: [eml("e2")] }), [], [mail(2)]).subject).toMatchObject({ title: "Day 2", files: [{ id: "e2" }] });
});
test("a mailbox at a public mail service is no website, and an email without a subject line leaves the box empty", () => {
  const part = intoDraft(at(subject("coldEmail")), "coldEmail", taken({ files: [eml("e1")] }), [], [{ id: "m", subject: "No subject", from: "ann@gmail.com", at: 1 }]);
  expect(part).not.toHaveProperty("address");
  expect(part.subject).toMatchObject({ title: "", fields: { fromAddress: "ann@gmail.com" } });
});
test("a sequence gets more emails, each with its subject line, and stops at 7", () => {
  const four = [1, 2, 3, 4], t = taken({ files: four.map((n) => eml(`e${n}`)) }), before = [1, 2, 3, 4, 5].map((n) => file(`o${n}`));
  const part = intoDraft(at(subject("sequence", { files: before })), "sequence", t, [], four.map(mail));
  expect(part.subject!.files.map((f) => f.id)).toEqual(["o1", "o2", "o3", "o4", "o5", "e1", "e2"]);
  expect(part.subject!.files[5]).toMatchObject({ subject: "Day 1", from: "mia@mail.larkfield.example" });
  expect(part.subject!.title).toBe("");
  expect(leftOver(at(subject("sequence", { files: before })), "sequence", 4)).toBe(2);
  expect(leftOver(at(subject("sequence")), "sequence", 4)).toBe(0);
});
test("the sender is read from a From line", () => {
  expect(senderOf('"Lark, Mia" <Mia@shop.example>')).toEqual({ fromName: "Lark, Mia", fromAddress: "Mia@shop.example" });
  expect(senderOf("mia@shop.example")).toEqual({ fromAddress: "mia@shop.example" });
  expect(senderOf("Undisclosed")).toEqual({});
});
test("where it came from is kept with its type, goes with a removed email, and is never sent with the start", () => {
  const mailed = taken({ files: [eml("e1")], origin: { ...origin, provider: "gmail" } }), d = at(intoDraft(at(subject("newsletter")), "newsletter", mailed, [], [mail(1)]).subject!);
  expect(importedOf(d.subject)).toMatchObject({ provider: "gmail", item: "101" });
  expect(importedOf({ ...d.subject, files: [file("other")] })).toBeUndefined();
  expect(importedOf(subject("searchAd", { origin }))).toEqual(origin);
  // One of another kind, however it got there, is not this test's.
  expect(importedOf(subject("socialAd", { origin }))).toBeUndefined();
  expect(JSON.stringify(subjectStart(d))).not.toContain("7770001111");
});
test("each test of several groups remembers it, and a scheduled one has no test yet", () => {
  expect(originsToKeep({ uuid: "u1" })).toEqual(["u1"]);
  expect(originsToKeep({ runs: ["u1", "u2"] })).toEqual(["u1", "u2"]);
  expect(originsToKeep(null)).toEqual([]);
});
