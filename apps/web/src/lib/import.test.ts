import { expect, test } from "vitest";
import { blank, type DraftFile, type DraftSubject } from "@/screens/app";
import { subjectStart } from "@/screens/new-test-types";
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
test("a social ad gets its words, its name and its picture; a second import swaps the first one's picture and keeps an own one", () => {
  const picture = (id: string) => ({ id, name: "p.jpg", mime: "image/jpeg", size: 5 }), own = { ...file("own"), name: "own.png", mime: "image/png" };
  const first = intoDraft(at(subject("socialAd", { files: [own] })), "socialAd", taken({ title: "Autumn", text: "Dry feet", fields: { headline: "Boots", button: "Shop now" } }), [picture("a1")]);
  expect(first.subject).toMatchObject({ title: "Autumn", text: "Dry feet", fields: { headline: "Boots", button: "Shop now" } });
  expect(first.subject!.files.map((f) => [f.id, f.progress])).toEqual([["own", 1], ["a1", 1]]);
  const second = intoDraft(at(first.subject!), "socialAd", taken({ title: "Other", fields: {} }), [picture("a2")]);
  expect(second.subject).toMatchObject({ title: "Autumn", text: "Dry feet" });
  expect(second.subject!.files.map((f) => f.id)).toEqual(["own", "a2"]);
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
