// @vitest-environment happy-dom
// Filling New test from a connected account: who sees the button, what is asked and when, and what a take does to the form. No account is ever reached.
import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Taken } from "@/lib/connect";
import { blank, draft, type Draft, type DraftSubject } from "./app";
import { all, clear, click, draw, find, later, said, type as write, waits } from "./dom.fixture";
import { pickType } from "./new-test-types";

const data: Record<string, unknown> = {}, asked: { fn: string; args: Record<string, unknown> }[] = [], answers: Record<string, (args: never) => unknown> = {};
let role = "admin";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()), refresh: () => {},
  useData: (fn: string, args: unknown) => ({ data: args ? data[fn] : undefined, error: undefined }),
  call: async (fn: string, args: Record<string, unknown>) => { asked.push({ fn, args }); if (!answers[fn]) throw new Error(`Not expected: ${fn}`); return await answers[fn](args as never); },
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role, me: { staff: false } }) }));
const { Problem } = await import("@/lib/call"), { AdForm, adWhy } = await import("./new-test-ad"), { EmailForm } = await import("./new-test-email"), { SocialForm } = await import("./new-test-social"), { SeriesForm } = await import("./new-test-kinds"), { partOf, withPart, asCampaign } = await import("./new-test-campaign");

const ON = { gmail: true, googleAds: true, meta: true, fake: false, canConnect: true };
const connection = (o: object = {}) => ({ id: "c1", provider: "gmail", label: "ann@larkfield.example", by: "Ann", mine: true, connectedAt: 1, canRemove: true, shares: [], ...o });
const origin = { provider: "googleAds" as const, connection: "c1", account: "777", item: "101" };
const taken = (o: Partial<Taken> = {}): Taken => ({ fields: {}, files: [], pictures: [], notes: [], origin, ...o });
const mail = (n: number) => ({ id: `m${n}`, subject: `Day ${n}`, from: `Mia <mia@larkfield.example>`, at: Date.UTC(2026, 11, n, 12) });
const submitted = vi.fn();
function Form({ type }: { type: DraftSubject["type"] }) {
  const [d, setD] = useState<Draft>(draft.now), set = (p: Partial<Draft>) => { draft.now = { ...draft.now, ...p }; setD(draft.now); }, p = { d, set, add: () => {}, remove: () => {} };
  return <form onSubmit={(e) => { e.preventDefault(); submitted(); }}>{type === "searchAd" ? <AdForm d={d} set={set} landing={false} /> : type === "sequence" ? <SeriesForm {...p} /> : type === "socialAd" || type === "socialPost" ? <SocialForm {...p} /> : <EmailForm {...p} />}</form>;
}
const show = async (type: DraftSubject["type"]) => { draft.now = pickType(blank(), type); await draw(<Form type={type} />); };
const fns = () => asked.map((a) => a.fn);
beforeEach(() => { role = "admin"; asked.length = 0; submitted.mockClear(); for (const o of [data, answers]) for (const k of Object.keys(o)) delete o[k]; data["connections.on"] = ON; data["connections.list"] = [connection()]; });
afterEach(async () => { vi.useRealTimers(); expect(document.querySelectorAll("[title]")).toHaveLength(0); await clear(); });

describe("the button", () => {
  test("stands on every form an account can fill, with that account's name", async () => {
    data["connections.list"] = [connection(), connection({ id: "c2", provider: "googleAds" }), connection({ id: "c3", provider: "meta" })];
    for (const [type, name] of [["newsletter", "Gmail"], ["coldEmail", "Gmail"], ["productEmail", "Gmail"], ["sequence", "Gmail"], ["searchAd", "Google Ads"], ["socialAd", "Meta"], ["socialPost", "Meta"]] as const) { await show(type); expect(find("button", `From ${name}`), type).toBeDefined(); await clear(); }
    await show("pressRelease");
    expect(said()).not.toContain("From Gmail");
  });
  test("isn't there while the provider is off, with nothing connected, with someone else's mailbox, or with an ended connection", async () => {
    const none = async () => { await show("newsletter"); expect(said()).not.toContain("From Gmail"); await clear(); };
    data["connections.on"] = { ...ON, gmail: false }; await none();
    data["connections.on"] = undefined; await none();
    data["connections.on"] = ON; data["connections.list"] = []; await none();
    data["connections.list"] = [connection({ mine: false })]; await none();
    data["connections.list"] = [connection({ mine: false, ended: { at: 1, why: "refused" } })]; await none();
  });
  test("with only ended connections it says so instead, and only an Admin gets the way to connect again", async () => {
    data["connections.list"] = [connection({ ended: { at: 1, why: "expired" } })];
    await show("newsletter");
    expect(find("button", "From Gmail")).toBeUndefined(); expect(said()).toContain("Your Gmail connection has ended."); expect(document.querySelector("a[href='/app/settings/accounts']")).not.toBeNull();
    await clear(); data["connections.on"] = { ...ON, canConnect: false }; await show("newsletter");
    expect(said()).toContain("An owner or admin can connect it again in Settings."); expect(document.querySelector("a[href='/app/settings/accounts']")).toBeNull();
    // One that still works is offered alone.
    await clear(); data["connections.list"] = [connection({ id: "old", label: "old@larkfield.example", ended: { at: 1, why: "expired" } }), connection()]; answers["gmail.list"] = () => ({ items: [] });
    await show("newsletter"); await click("button", "From Gmail");
    expect(said()).not.toContain("connection has ended"); expect(said()).not.toContain("old@larkfield.example"); expect(asked[0]!.args).toMatchObject({ id: "c1" });
  });
  test("a colleague's ad account can be used", async () => {
    data["connections.list"] = [connection({ provider: "googleAds", mine: false })];
    await show("searchAd");
    expect(find("button", "From Google Ads")).toBeDefined();
  });
});

describe("Gmail", () => {
  test("the drafts come first, with what is being waited for; an email fills the form", async () => {
    const list = later<unknown>(), take = later<Taken>();
    answers["gmail.list"] = () => list.promise; answers["gmail.take"] = () => take.promise;
    await show("newsletter"); await click("button", "From Gmail");
    expect(asked).toEqual([{ fn: "gmail.list", args: { team: "t1", id: "c1", box: "drafts" } }]);
    expect(waits()).toContain("Asking Gmail for your drafts…");
    await list.give({ items: [mail(1), mail(2)] });
    expect(said()).toMatch(/Day 1.*Mia <mia@larkfield.example>.*Dec 1, 2026/);
    expect(said()).not.toContain("social network");
    await click("button", "Use this email: Day 2");
    expect(asked[1]).toEqual({ fn: "gmail.take", args: { team: "t1", id: "c1", box: "drafts", messages: ["m2"] } });
    expect(waits()).toContain("Reading the email…");
    await take.give(taken({ files: [{ id: "a1", name: "Day 2.eml", mime: "message/rfc822", size: 9 }], notes: ["Imported without its list of recipients."], origin: { ...origin, provider: "gmail" } }));
    expect(all("dialog")).toHaveLength(0);
    expect(said()).toContain("Imported without its list of recipients.");
    expect(draft.now.subject).toMatchObject({ title: "Day 2", fields: { fromAddress: "mia@larkfield.example" }, files: [{ id: "a1", progress: 1 }], origin: { provider: "gmail" } });
  });
  test("Received asks nothing until three letters, and says what to type", async () => {
    vi.useFakeTimers();
    answers["gmail.list"] = (a: { box: string }) => ({ items: a.box === "received" ? [mail(3)] : [] });
    await show("newsletter"); await click("button", "From Gmail");
    expect(said()).toContain("No drafts in this mailbox.");
    await click("radio", "Received"); expect(said()).toContain("A social network’s alert may hold someone’s message.");
    expect(said()).toContain("Type a sender or a subject to search newsletters you received.");
    const tick = async () => await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await write("Search received emails", "la"); await tick();
    expect(asked).toHaveLength(1);
    await write("Search received emails", "l  a"); await tick();
    expect(asked).toHaveLength(1);
    await write("Search received emails", "lar"); await tick();
    expect(asked[1]).toEqual({ fn: "gmail.list", args: { team: "t1", id: "c1", box: "received", typed: "lar" } });
    expect(said()).toContain("Day 3");
  });
  test("More is there while there is more, even after an empty page", async () => {
    answers["gmail.list"] = (a: { page?: string }) => (a.page ? { items: [mail(4)] } : { items: [], next: "p2" });
    await show("coldEmail"); await click("button", "From Gmail"); await click("radio", "Sent");
    expect(said()).not.toContain("No sent emails");
    await click("button", "More");
    expect(asked.at(-1)!.args).toMatchObject({ box: "sent", page: "p2" });
    expect(said()).toContain("Day 4"); expect(find("button", "More")).toBeUndefined();
  });
  test("a sequence takes three to seven, oldest first", async () => {
    answers["gmail.list"] = () => ({ items: [8, 7, 6, 5, 4, 3, 2, 1].map(mail) }); answers["gmail.take"] = (a: { messages: string[] }) => taken({ files: a.messages.map((id) => ({ id: `f-${id}`, name: `${id}.eml`, mime: "message/rfc822", size: 1 })), origin: { ...origin, provider: "gmail" } });
    await show("sequence"); await click("button", "From Gmail"); await click("radio", "Sent");
    const use = () => find("button", /^Use these/) as HTMLButtonElement;
    expect(use().disabled).toBe(true);
    await click("checkbox", /Day 5/); await click("checkbox", /Day 3/);
    expect(use().disabled).toBe(true);
    await click("checkbox", /Day 4/); await click("checkbox", /Day 6/);
    expect(use().textContent).toBe("Use these 4 emails"); expect(use().disabled).toBe(false);
    for (const n of [1, 2, 7, 8]) await click("checkbox", new RegExp(`Day ${n}`));
    expect(use().disabled).toBe(true);
    for (const n of [1, 2, 7, 8]) await click("checkbox", new RegExp(`Day ${n}`));
    await click("button", "Use these 4 emails");
    expect(asked.at(-1)!.args.messages).toEqual(["m3", "m4", "m5", "m6"]);
    expect(draft.now.subject!.files.map((f) => f.subject)).toEqual(["Day 3", "Day 4", "Day 5", "Day 6"]);
  });
  test("what a sequence had no room for is said", async () => {
    answers["gmail.list"] = () => ({ items: [1, 2, 3].map(mail) }); answers["gmail.take"] = () => taken({ files: [1, 2, 3].map((n) => ({ id: `f${n}`, name: "a.eml", mime: "message/rfc822", size: 1 })), origin: { ...origin, provider: "gmail" } });
    draft.now = pickType(blank(), "sequence"); draft.now.subject!.files = [1, 2, 3, 4, 5].map((n) => ({ key: `o${n}`, id: `o${n}`, name: "o.eml", mime: "message/rfc822", size: 1, progress: 1 }));
    await draw(<Form type="sequence" />); await click("button", "From Gmail");
    for (const n of [1, 2, 3]) await click("checkbox", new RegExp(`Day ${n}`));
    expect(said()).toContain("This sequence has room for 2 more.");
    await click("button", "Use these 3 emails");
    expect(draft.now.subject!.files).toHaveLength(7);
    expect(said()).toContain("A sequence holds 7 emails, so 1 wasn’t added.");
  });
});

describe("Google Ads", () => {
  beforeEach(() => { data["connections.list"] = [connection({ provider: "googleAds" })]; });
  const ads = [{ id: "101", campaign: "Autumn", group: "Boots", headline: "Dry feet", paused: false }, { id: "105", campaign: "Autumn", group: "Socks", headline: "Warm socks", paused: true }, { id: "106", campaign: "Brand", group: "Name", headline: "Larkfield", paused: false }];
  test("the account, then its ads by campaign, then the form with its own errors", async () => {
    answers["googleAds.accounts"] = () => [{ id: "777", name: "Larkfield Boots" }, { id: "888", name: "Client", via: "999" }]; answers["googleAds.ads"] = () => ads;
    const take = later<Taken>(); answers["googleAds.take"] = () => take.promise;
    await show("searchAd"); await click("button", "From Google Ads"); await click("button", /Client/);
    expect(asked.at(-1)).toEqual({ fn: "googleAds.ads", args: { team: "t1", id: "c1", account: "888", via: "999" } });
    expect(said()).toMatch(/Autumn.*Dry feet.*Warm socks.*Paused.*Brand.*Larkfield/);
    await click("button", "Use this ad: Dry feet");
    expect(waits()).toContain("Reading the ad…");
    await take.give(taken({ fields: { headlines: `${"Long ".repeat(20)}\nDry feet\nBoots`, descriptions: "One.\nTwo.", finalUrl: "https://shop.example/x" }, notes: ["People search for: winter boots"] }));
    expect(said()).toContain("People search for: winter boots");
    // The form's own rules stand: the counter marks the long headline, and Start says why it waits.
    expect(said()).toContain("99/30");
    draft.now.subject!.title = "winter boots"; expect(adWhy(draft.now)).toContain("Headline 1 is over 90 characters");
    expect(draft.now.address).toBe("https://shop.example");
  });
  test("one account goes straight to its ads; an empty one says so; a failure says why and can be tried again", async () => {
    answers["googleAds.accounts"] = () => [{ id: "777", name: "Larkfield Boots" }]; let ok = false;
    answers["googleAds.ads"] = () => { if (!ok) throw new Problem("offline", "Google couldn’t be read just now. Try again in a minute."); return []; };
    await show("searchAd"); await click("button", "From Google Ads");
    expect(said()).toContain("Google couldn’t be read just now.");
    ok = true; await click("button", "Try again");
    expect(fns()).toEqual(["googleAds.accounts", "googleAds.ads", "googleAds.ads"]);
    expect(said()).toContain("No search ads in this account.");
  });
  test("an ended connection says so, and only an Admin gets the way to connect it again", async () => {
    answers["googleAds.accounts"] = () => { throw new Problem("ended", "This account’s connection has ended. An owner or admin can connect it again in Settings."); };
    await show("searchAd"); await click("button", "From Google Ads");
    expect(said()).toContain("Your Google Ads connection has ended.");
    expect(document.querySelector("a[href='/app/settings/accounts']")).not.toBeNull(); expect(find("button", "Try again")).toBeUndefined();
    await clear(); role = "member"; data["connections.on"] = { ...ON, canConnect: false };
    await show("searchAd"); await click("button", "From Google Ads");
    expect(said()).toContain("An owner or admin can connect it again"); expect(document.querySelector("a[href='/app/settings/accounts']")).toBeNull();
  });
  test("several connections are a list first", async () => {
    data["connections.list"] = [connection({ provider: "googleAds" }), connection({ id: "c2", provider: "googleAds", label: "agency@example.test", by: "Bo" })]; answers["googleAds.accounts"] = () => [];
    await show("searchAd"); await click("button", "From Google Ads");
    expect(asked).toHaveLength(0);
    await click("button", /agency@example.test/);
    expect(asked[0]!.args).toMatchObject({ id: "c2" });
    await click("button", "Change account");
    expect(find("button", /ann@larkfield.example/)).toBeDefined();
  });
  test("a take that is refused leaves the form alone and the list there", async () => {
    answers["googleAds.accounts"] = () => [{ id: "777", name: "L" }]; answers["googleAds.ads"] = () => ads; answers["googleAds.take"] = () => { throw new Problem("not_found", "That ad isn’t there any more. Pick another one."); };
    await show("searchAd"); const before = draft.now;
    await click("button", "From Google Ads"); await click("button", "Use this ad: Larkfield");
    expect(said()).toContain("That ad isn’t there any more."); expect(find("button", "Use this ad: Dry feet")).toBeDefined(); expect(draft.now).toBe(before);
  });
  test("closing while an ad is read changes nothing, and Enter in the sheet never starts the test", async () => {
    answers["googleAds.accounts"] = () => [{ id: "777", name: "L" }]; answers["googleAds.ads"] = () => ads; const take = later<Taken>(); answers["googleAds.take"] = () => take.promise;
    await show("searchAd"); await click("button", "From Google Ads"); await click("button", "Use this ad: Larkfield");
    await act(async () => { document.querySelector("[role=dialog]")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(submitted).not.toHaveBeenCalled();
    const before = draft.now; await click("button", "Cancel"); await take.give(taken({ fields: { headlines: "X" } }));
    expect(draft.now).toBe(before);
  });
  test("pretend accounts are marked", async () => {
    data["connections.on"] = { ...ON, fake: true }; answers["googleAds.accounts"] = () => [];
    await show("searchAd"); await click("button", "From Google Ads");
    expect(said()).toContain("Pretend accounts");
  });
});

describe("Meta", () => {
  beforeEach(() => { data["connections.list"] = [connection({ provider: "meta" })]; answers["meta.accounts"] = () => [{ id: "55", name: "Larkfield" }]; answers["meta.ads"] = (a: { after?: string }) => (a.after ? { items: [{ id: "9002", name: "B", text: "", paused: false, video: false }] } : { items: [{ id: "9001", name: "A", text: "Dry feet all winter", paused: false, video: true }], next: "n" }); });
  test("an ad brings its picture, and the pictures are asked for one step later", async () => {
    const pictures = later<unknown>(); answers["meta.take"] = () => taken({ text: "Dry feet", pictures: ["https://x.fbcdn.net/1.jpg"], origin: { ...origin, provider: "meta" } }); answers["import.pictures"] = () => pictures.promise;
    await show("socialAd"); await click("button", "From Meta");
    expect(said()).toMatch(/Dry feet all winter.*Video/);
    await click("button", "More"); await click("button", "Use this ad: Dry feet all winter");
    expect(waits()).toContain("Fetching its picture…"); expect(asked.at(-1)!.args).toEqual({ team: "t1", urls: ["https://x.fbcdn.net/1.jpg"] });
    await pictures.give([{ id: "p1", name: "picture-1.jpg", mime: "image/jpeg", size: 5 }]);
    expect(draft.now.subject).toMatchObject({ text: "Dry feet", files: [{ id: "p1" }] });
  });
  test("without its picture the words still arrive, and nothing claims the picture did", async () => {
    answers["meta.take"] = () => taken({ text: "Dry feet", pictures: ["https://x.fbcdn.net/1.jpg"], notes: ["This ad is a video. Its still picture was imported. Upload the video to test its opening."], origin: { ...origin, provider: "meta" } }); answers["import.pictures"] = () => { throw new Problem("offline", "x"); };
    await show("socialAd"); await click("button", "From Meta"); await click("button", "Use this ad: Dry feet all winter");
    expect(draft.now.subject!.text).toBe("Dry feet"); expect(said()).toContain("Its picture couldn’t be fetched. Add it yourself."); expect(said()).not.toContain("was imported");
  });
});

describe("a Page's own posts", () => {
  const post = (n: number, text = `Post ${n}`) => ({ id: `5001_${n}`, text, at: Date.UTC(2026, 11, n, 12) });
  beforeEach(() => {
    data["connections.list"] = [connection({ provider: "meta", posts: true })]; answers["meta.accounts"] = () => [{ id: "55", name: "Larkfield" }]; answers["meta.ads"] = () => ({ items: [{ id: "9001", name: "A", text: "Dry feet all winter", paused: false, video: false }] });
    answers["meta.pages"] = () => [{ id: "5001", name: "Larkfield Boots" }, { id: "5002", name: "Quiet Lamps" }]; answers["meta.posts"] = (a: { page: string; after?: string }) => (a.page === "5002" ? { items: [] } : a.after ? { items: [post(1)] } : { items: [post(3), post(2, "")], next: "n" });
  });
  test("a post fills the text, the picture and the Page's name, and every note is shown", async () => {
    answers["meta.takePost"] = () => taken({ text: "New soles", fields: { name: "Larkfield Boots" }, pictures: ["https://x.fbcdn.net/1.jpg"], notes: ["This post is a video. Its still picture was imported. Upload the video to test its opening."], origin: { provider: "meta", connection: "c1", account: "5001", item: "5001_3" } }); answers["import.pictures"] = () => [{ id: "p1", name: "picture-1.jpg", mime: "image/jpeg", size: 5 }];
    await show("socialPost"); await click("button", "From Meta"); await click("radio", "Page posts"); await click("button", /Larkfield Boots/);
    expect(asked.at(-1)).toEqual({ fn: "meta.posts", args: { team: "t1", id: "c1", page: "5001" } }); expect(said()).toContain("Post without words");
    await click("button", "More"); expect(asked.at(-1)!.args).toMatchObject({ after: "n" }); expect(said()).toMatch(/Post 3.*Post without words.*Post 1/);
    await click("button", "Use this post: Post 3");
    expect(asked.find((a) => a.fn === "meta.takePost")!.args).toEqual({ team: "t1", id: "c1", page: "5001", post: "5001_3" });
    expect(draft.now.subject).toMatchObject({ text: "New soles", fields: { name: "Larkfield Boots" }, files: [{ id: "p1" }], origin: { account: "5001", item: "5001_3" } });
    expect(all("dialog")).toHaveLength(0); expect(said()).toContain("Its still picture was imported.");
  });
  test("a Page without posts says so, and another can be picked", async () => {
    await show("socialPost"); await click("button", "From Meta"); await click("radio", "Page posts"); await click("button", /Quiet Lamps/);
    expect(said()).toContain("No posts on this Page."); await click("button", "Change Page"); expect(find("button", /Larkfield Boots/)).toBeDefined();
  });
  test("there is no tab for an ad, or without the Page permissions, and the ads still work", async () => {
    await show("socialAd"); await click("button", "From Meta"); expect(fns()).not.toContain("meta.pages"); expect(find("radio", "Page posts")).toBeUndefined(); await clear();
    answers["meta.pages"] = () => { throw new Problem("no_posts", "Connect Meta again with Page posts ticked."); };
    await show("socialPost"); await click("button", "From Meta"); expect(find("radio", "Page posts")).toBeUndefined(); expect(said()).not.toContain("Page posts"); expect(find("button", "Use this ad: Dry feet all winter")).toBeDefined(); await clear();
    // A connection that says it has none isn't asked.
    asked.length = 0; data["connections.list"] = [connection({ provider: "meta", posts: false })]; await show("socialPost"); await click("button", "From Meta"); expect(fns()).not.toContain("meta.pages"); expect(find("radio", "Page posts")).toBeUndefined();
  });
  test("while the Pages load the tab is there and says so, and the ads can be used", async () => {
    const wait = later<unknown>(); answers["meta.pages"] = () => wait.promise;
    await show("socialPost"); await click("button", "From Meta"); expect(find("button", "Use this ad: Dry feet all winter")).toBeDefined();
    await click("radio", "Page posts"); expect(waits()).toContain("Asking Meta for your Pages…"); await wait.give([{ id: "5001", name: "Larkfield Boots" }, { id: "5002", name: "Quiet Lamps" }]); expect(find("button", /Quiet Lamps/)).toBeDefined();
  });
  test("when the Pages can't be read the tab says why", async () => {
    answers["meta.pages"] = () => { throw new Problem("offline", "Meta couldn’t be read just now. Try again in a minute."); };
    await show("socialPost"); await click("button", "From Meta"); await click("radio", "Page posts"); expect(said()).toContain("Meta couldn’t be read just now."); expect(find("button", "Try again")).toBeDefined();
  });
});

test("in a campaign each part keeps its own import", async () => {
  data["connections.list"] = [connection(), connection({ id: "c2", provider: "googleAds" })]; answers["googleAds.accounts"] = () => [{ id: "777", name: "L" }]; answers["googleAds.ads"] = () => [{ id: "101", campaign: "A", group: "B", headline: "Dry feet", paused: false }]; answers["googleAds.take"] = () => taken({ fields: { headlines: "Dry feet" } });
  answers["gmail.list"] = () => ({ items: [1, 2, 3].map(mail) }); answers["gmail.take"] = () => taken({ files: [1, 2, 3].map((n) => ({ id: `f${n}`, name: "a.eml", mime: "message/rfc822", size: 1 })), origin: { ...origin, provider: "gmail" } });
  draft.now = asCampaign(blank());
  function Parts() { const [d, setD] = useState(draft.now), set = (type: "searchAd" | "sequence") => (p: Partial<Draft>) => { draft.now = withPart(draft.now, type, p); setD(draft.now); }; return <><AdForm d={partOf(d, "searchAd")} set={set("searchAd")} landing={false} /><SeriesForm d={partOf(d, "sequence")} set={set("sequence")} add={() => {}} remove={() => {}} /></>; }
  await draw(<Parts />);
  await click("button", "From Google Ads"); await click("button", "Use this ad: Dry feet");
  await click("button", "From Gmail"); for (const n of [1, 2, 3]) await click("checkbox", new RegExp(`Day ${n}`)); await click("button", "Use these 3 emails");
  expect(partOf(draft.now, "searchAd").subject).toMatchObject({ fields: { headlines: "Dry feet" }, origin: { provider: "googleAds" } });
  expect(partOf(draft.now, "sequence").subject).toMatchObject({ files: [{ id: "f1" }, { id: "f2" }, { id: "f3" }], origin: { provider: "gmail" } });
});
