import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

const picture = (name: string): E.SubjectFile => ({ name, mime: "image/png", size: 1, asset: name }) as E.SubjectFile;
const subject = (type: E.Subject["type"], over: Partial<E.Subject> = {}): E.Subject => ({ type, title: "Larkfield", text: "", files: [], fields: {}, ...over }) as E.Subject;
const get = (all: E.Check[], id: string) => all.find((c) => c.id === id);
const results = (all: E.Check[], ...ids: string[]) => ids.map((id) => get(all, id)?.result);
const warns = (all: E.Check[]) => all.filter((c) => c.result === "warning").map((c) => c.id);
/** What holds for every check here. */
const sound = (all: E.Check[]) => {
  for (const c of all) {
    expect([c.id, c.weight, c.result === "fail", c.examples.length <= 5]).toEqual([c.id, 0, false, true]);
    expect(`${c.title} ${c.detail}`).not.toMatch(/climbos|spam|undefined|NaN|null/i);
    expect([c.id, c.title.length > 0, /[.!?]$/.test(c.detail)]).toEqual([c.id, true, true]);
  }
  expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
  return all;
};

const home = "We bake bread every morning in a small shop by the river. You can order online before nine and pick it up at noon. Our bakers start at three, so your loaf is still warm. ", sentence = (n: number) => `${Array.from({ length: n }, () => "bread").join(" ")}. `;
const three = E.piecesText([{ title: "Home", text: home.repeat(4) }, { title: "Careers", text: "We hire bakers who like early mornings and quiet work. You will learn how we mix, shape and bake our bread. Your first week is with a baker who has done this for years. ".repeat(5) }, { title: "Pricing", text: "You pay for the loaf and nothing else. We bring it to your door when you live near our shop. Our prices stay the same all year, and you can stop when you like. ".repeat(5) }]);

describe("the checks of pieces of writing", () => {
  const voice = (text: string, fields: Record<string, string> = {}) => sound(E.voiceChecks(subject("brandVoice", { text, fields })));
  it("measure a text", () => {
    const m = E.voiceMeasures("You can go. We can’t! Will your internationalization work today?");
    expect(m).toEqual({ words: 10, sentence: 10 / 3, you: 20, we: 10, exclaims: 100 / 3, questions: 100 / 3, long: 0.1 });
    expect(E.voiceMeasures("")).toEqual({ words: 0, sentence: 0, you: 0, we: 0, exclaims: 0, questions: 0, long: 0 });
  });
  it("pass three pieces in one voice", () => {
    const all = voice(three, { never: "cheap\nleverage", rules: "Say you" });
    expect(warns(all)).toEqual([]);
    expect(results(all, "never", "drift", "rules")).toEqual(["pass", "pass", "notChecked"]);
    expect([get(all, "never")!.detail, get(all, "rules")!.detail]).toEqual(["None of your banned words appear.", "Your written rules are judged by the report’s writer, not counted."]);
    expect([get(voice(three), "never"), get(voice(three), "rules")]).toEqual([undefined, undefined]);
  });
  it("find a banned word as a whole word, and quote it", () => {
    const found = get(voice(E.piecesText([{ title: "Home", text: "Good bread. Cheap. It is CHEAP bread." }, { title: "Jobs", text: "We sell cheaply." }]), { never: "cheap" }), "never")!;
    expect([found.result, found.detail]).toEqual(["warning", "Found “cheap” in “Home”."]);
    expect(found.examples).toEqual(["“Home”: Cheap.", "“Home”: It is CHEAP bread."]);
    expect(get(voice(E.piecesText([{ title: "Home", text: "Don’t say synergy (ever)" }, { title: "Two", text: "C++ und Straße" }]), { never: "don't\nc++\nsynergy\nstraße" }), "never")!.detail).toBe("Found “don't” and “synergy” in “Home”, “c++” and “straße” in “Two”.");
    expect(get(voice(E.piecesText([{ title: "一", text: "这个很便宜。" }, { title: "二", text: "好" }]), { never: "便宜" }), "never")!.result).toBe("warning");
  });
  it("name the piece that drifts, with the numbers", () => {
    const long = get(voice(E.piecesText([{ title: "A", text: sentence(10).repeat(8) }, { title: "B", text: sentence(11).repeat(8) }, { title: "C", text: sentence(30).repeat(4) }])), "drift")!;
    expect([long.result, long.examples]).toEqual(["warning", ["“C”: 30 words a sentence, the others about 10.5"]]);
    const you = get(voice(E.piecesText([{ title: "A", text: "You bake your own bread at home. ".repeat(12) }, { title: "B", text: "You eat your own bread at home. ".repeat(12) }, { title: "C", text: "Customers bake their own bread at home. ".repeat(12) }])), "drift")!;
    expect(you.examples).toEqual(["“C”: never says “you”, and every other piece does"]);
  });
  it("don't judge a short piece", () => {
    const all = voice(E.piecesText([{ title: "A", text: home.repeat(3) }, { title: "B", text: "Short." }]));
    expect([get(all, "length")!.result, get(all, "length")!.detail, get(all, "length")!.examples]).toEqual(["notChecked", "A piece under 60 words is too short to judge.", ["“B”"]]);
    expect(get(all, "drift")!.result).toBe("notChecked");
  });
});

describe("the checks of support replies", () => {
  const good = { asked: "Hello, my kettle leaks after two weeks. Can I get another one?", reply: "Hi [name],\nWe’re sorry your kettle leaks. That shouldn’t happen after two weeks. We’ll send a replacement by Friday, and you don’t need to return the old one. Please throw it away, since it isn’t safe to use. You will get an email with a tracking link when the parcel leaves us. If the new kettle leaks as well, reply to this email and we’ll give you your money back. Thank you for telling us about it, and we hope the new one lasts for many years.\n[name]" };
  const support = (all: E.Exchange[], fields: Record<string, string> = {}) => sound(E.supportChecks(subject("support", { text: E.exchangesText(all), fields })));
  it("pass an ordinary reply, with the scrub's marks in it", () => {
    const all = support([good], { never: "unfortunately", rules: "Say sorry once" });
    expect(warns(all)).toEqual([]);
    expect(results(all, "never", "answer", "next", "length", "placeholders", "rules")).toEqual(["pass", "pass", "pass", "pass", "pass", "notChecked"]);
  });
  it("name the reply that has a problem", () => {
    const all = support([good, { asked: "Where is my parcel? It should have been here on Monday.", reply: "Dear {{first_name}}, unfortunately the sale ended." }, { asked: "Why was I charged twice?", reply: "Dear [CUSTOMER NAME], we looked at your account and the bank. ".concat("The charge is fine and the bank is right. ".repeat(40)) }], { never: "unfortunately" });
    expect(warns(all)).toEqual(["never", "answer", "next", "length", "placeholders"]);
    expect([get(all, "never")!.detail, get(all, "answer")!.examples, get(all, "next")!.examples, get(all, "length")!.examples, get(all, "placeholders")!.examples]).toEqual(["Found “unfortunately” in reply 2.", ["Reply 2"], ["Reply 2", "Reply 3"], ["Reply 2: 6 words", expect.stringMatching(/^Reply 3: \d+ words$/)], ["Reply 2: {{first_name}}", "Reply 3: [CUSTOMER NAME]"]]);
  });
  it("know what happens next from what a customer can do or expect, and are silent when unsure", () => {
    const next = (reply: string) => get(support([{ asked: "Where is it?", reply }]), "next")!;
    for (const reply of ["Use the link on the sign-in page to choose a new password.", "A new jacket is on its way to you and you don’t need to send the old one back.", "Your refund of $20 was sent today and should show in your account tomorrow.", "Hold the button for five seconds, then open the app and choose Reset.", "Sorry about that. You’ll have it back on Friday.", "I’m sorry it broke. Just let us know which colour you want."]) expect([reply, next(reply).result]).toEqual([reply, "pass"]);
    // An answer that needs nothing more isn't a problem.
    for (const reply of ["Yes, the shop is open on Boxing Day from 10 to 4.", "The lamp is 40 cm tall and the cable is black."]) expect([reply, next(reply).result]).toEqual([reply, "notChecked"]);
    expect(next("Thank you for your message. We are sorry that the kettle was broken.")).toMatchObject({ result: "warning", detail: "We found no words that say what happens next or what the customer can do." });
  });
  it("look for words only where they can", () => {
    const all = support([{ asked: "Wo ist mein Paket geblieben?", reply: "Ihr Paket ist geblieben, wo es war, und niemand weiß, warum das so ist oder was wir da machen." }]);
    expect(results(all, "answer", "next")).toEqual(["pass", "notChecked"]);
    expect(results(support([{ asked: "我的包裹在哪里？", reply: "您好，包裹明天送到。" }]), "answer", "next")).toEqual(["notChecked", "notChecked"]);
    expect(support([{ asked: "Where is it?", reply: "See [our page](https://a.example) and [email] us, we’ll help you with the rest of it today, please." }]).find((c) => c.id === "placeholders")!.result).toBe("pass");
    expect(E.supportChecks(subject("support", { text: "" }))).toEqual([]);
  });
});

describe("the checks of an app listing", () => {
  const files = ["icon.png", "1.png", "2.png", "3.png", "4.png"].map(picture), tall: [number, number] = [1290, 2796], sizes: [number, number][] = [[1024, 1024], tall, tall, tall, tall];
  const good = subject("appListing", { title: "Larkfield Budget Plan.", text: "See what is left to spend each day. Add a bill once and it is counted every month.", files, fields: { subtitle: "Know what is left today", icon: "icon.png", term: "budget planner", price: "Free" } });
  const listing = (over: Partial<E.Subject> = {}, s: ([number, number] | null)[] = sizes) => sound(E.listingChecks({ ...good, ...over, fields: { ...good.fields, ...over.fields } }, s));
  it("pass an ordinary one", () => {
    const all = listing();
    expect(warns(all)).toEqual([]);
    expect(results(all, "name", "subtitle", "firstLine", "shots", "icon", "term", "price", "others")).toEqual(["pass", "pass", "pass", "pass", "pass", "pass", undefined, "notChecked"]);
    expect(get(all, "others")!.detail).toBe("The other apps’ icons are simple drawings, so yours may stand out more here than in a real store.");
  });
  it("warn about each problem", () => {
    const one = (id: string, over: Partial<E.Subject>, s?: ([number, number] | null)[]) => get(listing(over, s), id)!.result;
    expect([one("name", { title: "Larkfield Budget Planner and Bills" }), one("subtitle", { fields: { subtitle: "" } }), one("subtitle", { fields: { subtitle: "Know what is left to spend every day" } })]).toEqual(["warning", "warning", "warning"]);
    expect([one("firstLine", { text: "Welcome to the best app" }), one("firstLine", { text: "Larkfield Budget Plan. is an app" }), one("firstLine", { text: "" })]).toEqual(["warning", "warning", "warning"]);
    expect([one("shots", { files: files.slice(0, 3) }), one("shots", {}, [[1024, 1024], tall, tall, [2796, 1290], tall]), one("shots", {}, [[1024, 1024], tall, null, tall, tall])]).toEqual(["warning", "warning", "notChecked"]);
    expect([one("icon", { fields: { icon: "" } }), one("icon", {}, [[1024, 800], tall, tall, tall, tall]), one("icon", {}, [null, tall, tall, tall, tall])]).toEqual(["warning", "warning", "notChecked"]);
    expect([one("term", { fields: { term: "sleep sounds" } }), one("term", { fields: { term: "budgets" } }), one("price", { fields: { price: "" } })]).toEqual(["warning", "pass", "notChecked"]);
  });
});

describe("the checks of a video", () => {
  const video = (over: Partial<E.Subject> = {}, o: { thumb: [number, number] | null; seconds: number | null } = { thumb: [1280, 720], seconds: 30 }) => sound(E.videoChecks(subject("youtube", { title: "How to bake bread in a cold kitchen", files: [picture("t.png"), { ...picture("v.mp4"), mime: "video/mp4" }], fields: { captions: "Today we bake." }, ...over }), o));
  it("pass an ordinary one", () => {
    expect(warns(video())).toEqual([]);
    expect(results(video(), "title", "thumb", "opening", "captions", "others")).toEqual(["pass", "pass", "pass", "pass", "notChecked"]);
  });
  it("warn about each problem", () => {
    const title = (t: string) => get(video({ title: t }), "title")!.result;
    expect([title("How to bake bread in a cold kitchen without a proofing box or any other tool"), title("HOW TO BAKE BREAD"), title("Bread!!"), title("Bread! Now"), title("DIY PCB")]).toEqual(["warning", "warning", "warning", "pass", "pass"]);
    const thumb = (t: [number, number] | null, files?: E.SubjectFile[]) => get(video(files ? { files } : {}, { thumb: t, seconds: 30 }), "thumb")!.result;
    expect([thumb([1280, 960]), thumb([640, 360]), thumb(null), thumb(null, [])]).toEqual(["warning", "warning", "notChecked", "warning"]);
    expect(get(video({}, { thumb: [1280, 720], seconds: 4 }), "opening")!.result).toBe("warning");
    expect(get(video({ fields: {} }), "captions")).toMatchObject({ result: "warning", detail: expect.stringContaining("Many people watch with the sound off.") });
    const bare = video({ files: [picture("t.png")], fields: {} }, { thumb: [1280, 720], seconds: null });
    expect([get(bare, "opening")!.detail, get(bare, "captions")]).toEqual(["Upload the first 30 seconds to test the opening.", undefined]);
  });
});

describe("the checks of a sequence", () => {
  const texts = ["You signed up yesterday, so here is how to bake your first loaf with flour, water, salt and a little time.", "Most people stop when the dough sticks. Wet your hands, fold it four times and leave it alone until evening comes.", "Three customers show the bread they made last month, with pictures of what went wrong and how they fixed it.", "The course opens on Monday. It has six lessons, each about twenty minutes long, and a baker answers questions.", "This is the last note about the course. If bread is not for you, keep the free recipe and we stop writing."];
  const five = texts.map((text, i) => ({ subject: `Letter ${["one", "two", "three", "four", "five"][i]}`, text, links: ["https://larkfield.example/course", "https://larkfield.example/unsubscribe"] }));
  it("pass an ordinary one", () => {
    const all = sound(E.seriesChecks(five, [0, 2, 4, 6, 8]));
    expect(warns(all)).toEqual([]);
    expect(get(all, "count")).toMatchObject({ result: "pass", detail: "5 emails over 8 days." });
  });
  it("warn about each problem", () => {
    const same = sound(E.seriesChecks([five[0]!, { ...five[1]!, subject: "Letter ONE " }, { ...five[2]!, text: `${texts[0]} Bye.` }], [0, 2, 4]));
    expect(get(same, "repeats")).toMatchObject({ result: "warning", examples: ["Emails 1 and 2 have the same subject line", "Emails 1 and 3 share most of their words"] });
    expect(get(sound(E.seriesChecks(five, [0, 0, 1, 2, 3])), "spacing")).toMatchObject({ result: "warning", examples: ["Emails 1 and 2 arrive on the same day"] });
    const links = ["a", "b", "c", "d", "a"].map((p, i) => ({ ...five[i]!, links: ["https://larkfield.example/preferences", `https://larkfield.example/${p}?utm=1`] }));
    expect(get(sound(E.seriesChecks(links, [0, 2, 4, 6, 8])), "ask")!.result).toBe("warning");
    expect(E.seriesChecks([], [])).toEqual([]);
  });
});

describe("the checks of a product email", () => {
  const product = (moment: string, over: Partial<{ subject: string; text: string; links: string[] }> = {}) => sound(E.productChecks({ subject: "Your receipt from Larkfield", text: "Thanks for your order. You can see it in your account.", links: ["https://larkfield.example/orders"], ...over }, moment));
  it("pass ordinary ones", () => {
    expect(warns(product("receipt"))).toEqual([]);
    expect(warns(product("reset", { subject: "Reset your password", text: "Click the button to choose a new password. The link works for 30 minutes." }))).toEqual([]);
    expect(product("welcome", { subject: "Hello" }).map((c) => c.id)).toEqual(["next"]);
  });
  it("warn about each problem", () => {
    expect(get(product("welcome", { text: "It is the end of the story and you are here.", links: [] }), "next")!.result).toBe("warning");
    expect(get(product("welcome", { text: "Reply to this email when you are ready.", links: [] }), "next")!.result).toBe("pass");
    expect(get(product("receipt", { subject: "Thank you from the team" }), "subject")!.result).toBe("warning");
    expect(get(product("receipt", { subject: "Danke", text: "Vielen Dank, wir freuen uns." }), "subject")!.result).toBe("notChecked");
    expect(get(product("reset", { text: "Act now! Buy now! Limited time, click here for your free gift." }), "selling")!.result).toBe("warning");
    expect(get(product("reset", { text: "Click the button to choose your new password." }), "expires")!.result).toBe("warning");
  });
});

describe("the checks of a translated page", () => {
  const german = "Wir backen jeden Morgen Brot in einem kleinen Laden am Fluss. Sie können bis neun Uhr bestellen und das Brot am Mittag abholen. Unsere Bäcker fangen um drei an, und das Brot ist noch warm, wenn Sie es mit nach Hause nehmen. ", english = home;
  const page = (text: string, lang: string | null = "de-AT", url = "https://larkfield.example/de") => ({ url, text, lang });
  const checks = (...pages: ReturnType<typeof page>[]) => sound(E.translatedChecks({ language: "de" }, pages));
  it("pass a page that is in its language", () => { const all = checks(page(german.repeat(2))); expect(results(all, "declared", "leftover")).toEqual(["pass", "pass"]); });
  it("name a page that is half English", () => {
    const all = checks(page(german.repeat(2)), page(german.repeat(2) + english.repeat(2), "de", "https://larkfield.example/de/jobs"));
    expect(get(all, "leftover")).toMatchObject({ result: "warning", detail: "About half of this page reads as English.", examples: ["https://larkfield.example/de/jobs"] });
    expect(get(checks(page(english.repeat(2))), "leftover")!.result).toBe("warning");
  });
  it("pass an ordinary Italian page, which shares short words with English", () => {
    const italian = "Facciamo il pane ogni mattina in un piccolo negozio vicino al fiume. Ordina online prima delle nove e ritiralo a mezzogiorno. I nostri fornai iniziano alle tre, così il pane è ancora caldo quando arrivi a casa. Se abiti in zona, lo portiamo a casa tua in bici, in auto o a piedi. ";
    expect(get(sound(E.translatedChecks({ language: "it" }, [page(italian, "it")])), "leftover")!.result).toBe("pass");
  });
  it("don't judge a short page, and read the declared language", () => {
    expect(get(checks(page("Wir backen Brot am Fluss.")), "leftover")!.result).toBe("notChecked");
    expect([get(checks(page(german, "en")), "declared")!, get(checks(page(german, null)), "declared")!].map((c) => [c.result, c.examples])).toEqual([["warning", ["https://larkfield.example/de: en"]], ["notChecked", ["https://larkfield.example/de"]]]);
    expect(get(checks(page(german, "den")), "declared")!.result).toBe("warning");
    expect(E.translatedChecks({ language: "de" }, [])).toEqual([]);
  });
  it("tell languages apart", () => {
    const said: Record<string, string> = { en: "The bread is on the table and you can have it with a cup of tea", es: "El pan está en la mesa y lo puedes comer con una taza de té", de: "Das Brot ist auf dem Tisch und du kannst es mit einer Tasse Tee essen", fr: "Le pain est sur la table et vous pouvez le manger avec une tasse de thé", pt: "O pão está na mesa e você pode comer com uma xícara de chá, que é do dia", it: "Il pane è sul tavolo e lo puoi mangiare con una tazza di tè che non è per me", nl: "Het brood is op de tafel en je kunt het eten met een kop van de thee", pl: "Chleb jest na stole i możesz go zjeść z herbatą, ale nie wiem, czy to się da", sv: "Brödet är på bordet och du kan äta det med en kopp te som är till dig", tr: "Ekmek masada ve bir fincan çay ile yemek için çok iyi, ama bu ne kadar" };
    for (const [id, text] of Object.entries(said)) { const best = Object.keys(said).map((l) => [l, E.looksLike(text, l)] as const).sort((a, b) => b[1] - a[1])[0]!; expect([id, best[0]]).toEqual([id, id]); }
    for (const id of E.READS) expect([id, E.looksLike("", id)]).toEqual([id, 0]);
    expect([E.looksLike("パンはテーブルの上にあります。", "ja") > 0.5, E.looksLike("빵은 식탁 위에 있습니다", "ko") > 0.5, E.looksLike("面包在桌子上", "zh") > 0.5, E.looksLike(english, "ja")]).toEqual([true, true, true, 0]);
    const ja = (text: string) => get(sound(E.translatedChecks({ language: "ja" }, [page(text, "ja")])), "leftover")!.result;
    expect([ja("私たちは毎朝、川のそばの小さな店でパンを焼いています。".repeat(6)), ja("パン " + english.repeat(2))]).toEqual(["pass", "warning"]);
  });
});

it("100,000 characters of anything take under half a second for every check", () => {
  const never = Array.from({ length: 30 }, (_, i) => (i ? `cheap${"a".repeat(i)}` : "cheap")).join("\n");
  for (const unit of ["a", "a ", "1 ", "cheap ", "cheapa", "you ", "a. ", ". ", "!", "\n", "[", "[A", "{{", "{{a ", "{a", "<A", "https://", "will ", "王", "é", "act ", "free ", "\u0301", "x".repeat(40) + " ", "Welcome to "]) {
    const text = unit.repeat(Math.ceil(100_000 / unit.length)).slice(0, 100_000), mail = { subject: text, text, links: [text] };
    const jobs: Record<string, () => unknown> = {
      voice: () => E.voiceChecks(subject("brandVoice", { text: `=== A ===\n${text}`, fields: { never } })), support: () => E.supportChecks(subject("support", { text: E.exchangesText([{ asked: text.slice(0, 50_000), reply: text.slice(0, 50_000) }]), fields: { never } })),
      listing: () => E.listingChecks(subject("appListing", { title: text.slice(0, 200), text, fields: { term: "bread maker" } }), []), video: () => E.videoChecks(subject("youtube", { title: text }), { thumb: null, seconds: null }),
      series: () => E.seriesChecks([mail, { ...mail }], [0, 2]), product: () => E.productChecks(mail, "reset"), translated: () => E.translatedChecks({ language: "de" }, [{ url: "u", text, lang: "de" }]), japanese: () => E.translatedChecks({ language: "ja" }, [{ url: "u", text, lang: "de" }]), measures: () => E.voiceMeasures(text),
    };
    for (const [name, job] of Object.entries(jobs)) { const at = performance.now(); job(); const took = performance.now() - at; expect([unit, name, took < 500 ? "fast" : took]).toEqual([unit, name, "fast"]); }
  }
}, 60_000);
