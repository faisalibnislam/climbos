import { describe, expect, it } from "vitest";
import * as E from "./index.ts";

const clean = (t: string) => E.scrubSupport(t).text;
/** What must be gone from a text, and what must still be there. */
const loses = (text: string, gone: string[], kept: string[] = []) => {
  const out = clean(text);
  for (const g of gone) expect([text, out.includes(g), g]).toEqual([text, false, g]);
  for (const k of kept) expect([text, out.includes(k) ? k : out]).toEqual([text, k]);
  expect(E.scrubbed(out)).toBe(true);
};

describe("personal details in support text", () => {
  const letter = "Hi Sarah,\nmy order #A-448213 hasn’t come. Call me on +44 20 7946 0958 or sarah.k@example.com. Card 4242 4242 4242 4242. 12 Baker Street, London NW1 6XE\n\nThanks,\nSarah Khan";
  it("are all taken out of an ordinary letter", () => {
    const { text, removed } = E.scrubSupport(letter);
    expect(text).toBe("Hi [name],\nmy order #[number] hasn’t come. Call me on [phone] or [email]. Card [card]. [address]\n\nThanks,\n[name]");
    expect(removed).toEqual({ emails: 1, phones: 1, cards: 1, numbers: 1, addresses: 1, links: 0, names: 2 });
    expect([E.scrubbed(letter), E.scrubbed(text)]).toEqual([false, true]);
  });
  it("don't include dates, prices, times, versions and sizes", () => {
    for (const t of ["It came on 2026-12-22", "It came on 22/12/2026, not 24.12.2026", "On 2026-12-22 14:30 it broke", "Between 2026-12-22 and 2026-12-24", "I paid $1,299.00", "I paid 1.299,00 € and £45.50", "It cost 120000 yen", "USD 12500 was charged", "version 14.2.1", "on iOS 18.2.1 and Chrome 126.0.6478.127", "Open 09:30-17:00 every day", "from 2025-2026", "a 1920x1080 screen", "a 10000mAh battery", "<script>alert(1)</script>", "Where is my refund?", "Hi, my order hasn’t come", "Hello, I need help", "Thanks for your help", "I had to drive for 2 hours", "It left 3 days ago via DHL", "I ordered 2 shirts and 3 hats", "Room 101", "Born 12/03/1984", "My order arrived broken", "The account is locked", "1) unplug it\n2) wait 30 seconds", "Is it 3-4 days?", "See https://shop.example/help/returns."]) expect([t, clean(t)]).toEqual([t, t]);
  });
  it("can still hold a name in the middle of a sentence, which the note says", () => {
    expect(clean("I spoke to Sarah yesterday")).toBe("I spoke to Sarah yesterday");
    expect(E.SCRUB_NOTE).toBe("Names inside a sentence aren’t found. Read the preview and remove any that are left.");
  });
  it("are found in names after a greeting, in any script", () => {
    for (const [t, out] of [["Dear Mr Khan,", "Dear [name],"], ["Dear Dr. José Núñez-O’Neill,\nhello", "Dear [name],\nhello"], ["hi sarah my order is late", "hi [name] my order is late"], ["Hi Łukasz and Zoë, thanks", "Hi [name], thanks"], ["Hello Ludwig van der Berg!", "Hello [name]!"], ["Sehr geehrte Frau Müller,", "Sehr geehrte [name],"], ["Guten Tag Herr Groß,", "Guten Tag [name],"], ["Bonjour Élodie,", "Bonjour [name],"], ["Hola Íñigo:", "Hola [name]:"], ["Здравствуйте, Анна!", "Здравствуйте, [name]!"], ["مرحبا فاطمة،", "مرحبا [name]،"], ["你好，王小明，", "你好，[name]，"], ["Good morning Aoife,", "Good morning [name],"], ["> Hi Sarah,", "> Hi [name],"]]) expect([t, clean(t!)]).toEqual([t, out]);
    for (const t of ["Hi there,", "Hello team,", "Dear customer,", "Dear Sir or Madam,", "Hi all", "Hi I can’t log in"]) expect(clean(t)).toBe(t);
    loses("田中様\nご連絡ありがとうございます。", ["田中"], ["ご連絡"]);
    loses("김민수님 안녕하세요", ["김민수"], ["안녕하세요"]);
  });
  it("are found in a signature", () => {
    for (const t of ["It broke.\n\nBest,\nSarah Khan\nHead of Design", "Es ist kaputt.\n\nMit freundlichen Grüßen\n\nJürgen Groß", "It broke.\nKind regards\nSarah", "It broke. Thanks, Sarah", "It broke. 12 Rose Lane, Leeds LS1 4AP. Regards, Sarah Khan", "It broke.\nCheers Sarah!", "It broke.\n— Sarah Khan", "It broke.\n--\nSarah Khan", "Il est cassé.\nCordialement,\nÉlodie Lefèvre", "It broke.\n\nSarah Khan", "Не работает.\n\nС уважением,\nАнна Иванова"]) loses(t, ["Sarah", "Khan", "Jürgen", "Groß", "Élodie", "Lefèvre", "Анна", "Иванова"].filter((n) => t.includes(n)), [t.split(/[.\n]/)[0]!]);
    expect(clean("Thanks\nMy order is late")).toBe("Thanks\nMy order is late");
    loses("My name is Sarah Khan and it broke", ["Sarah", "Khan"], ["and it broke"]);
  });
  it("are found in a chat log and in the head of a forwarded email", () => {
    loses("Sarah: it broke\nTom Berg: which one?\n[10:32] Sarah: the red one\n22/12/2026, 10:33 - Tom Berg: thanks\nsarah_k: ok\nAgent: bye", ["Sarah", "sarah", "Tom", "Berg"], ["it broke", "which one?", "the red one", "10:32", "22/12/2026", "Agent: bye"]);
    loses("From: Sarah Khan <sarah@example.com>\nSubject: Broken\nOn Mon, 22 Dec 2026 at 10:32, Tom Berg <tom@example.com> wrote:\nhello", ["Sarah", "Khan", "Tom", "Berg", "example.com"], ["Subject: Broken", "22 Dec 2026"]);
    for (const t of ["Problem: it broke", "Question: where is it?", "Order: late", "Size: M"]) expect(clean(t)).toBe(t);
  });
  it("are found in email addresses however they are written", () => {
    for (const t of ["sarah.k@example.com", "sarah (at) example.com", "sarah [at] example [dot] com", "sarah(at)example(dot)com", "sarah at example.com", "sarah at example dot com", "sarah.k@\nexample.com", "sarah.k\n@example.com", "sarah.k@example.\ncom", "sarah.k@example\n.com", "sarah @ example.com", "sarah@example", "mailto:sarah@example.com", "<sarah+x@mail.example.co.uk>", "jörg@müller.example", "sarah＠example.com", "sarah%40example.com"]) loses(`Write to ${t} please`, ["sarah", "example", "jörg", "müller"].filter((x) => t.includes(x)), ["Write to ", " please"]);
    loses("I’m @sarah_khan there", ["sarah"]);
  });
  it("are found in phone numbers", () => {
    for (const t of ["+44 20 7946 0958", "+44 (0)20 7946-0958", "(555) 010-0199", "555.010.0199", "020 7946 0958 ext. 123", "020 7946 0958 x123", "01 23 45 67 89", "030/1234567", "+49 30 123456-78", "0171-1234567", "555 0199", "07946095812", "+1 (555) 010‑0199", "٠٥٠ ١٢٣ ٤٥٦٧", "+91 98765 43210"]) { const out = clean(`Call me on ${t} today`); expect([t, out]).toEqual([t, "Call me on [phone] today"]); }
    expect(clean("Tel: 12345")).toBe("Tel: [phone]");
    expect(clean("Phone number is 44 82 1")).toBe("Phone number is [phone]");
  });
  it("are found in card, account and order numbers", () => {
    for (const t of ["4242424242424242", "4242-4242-4242-4242", "4242 4242 4242 4242 12", "3782 822463 10005"]) expect([t, clean(`It is ${t}.`)]).toEqual([t, "It is [card]."]);
    for (const t of ["GB29 NWBK 6016 1331 9268 19", "DE89370400440532013000", "NL91 ABNA 0417 1643 00", "de89 3704 0044 0532 0130 00", "NO93 8601 1117 947", "AB123456C", "1Z999AA10123456784", "A-448213", "4242 4242 4242 4243", "448213"]) { const out = clean(`It is ${t}, thanks`); expect([t, /\d/.test(out), out.startsWith("It is ["), out.endsWith("], thanks")]).toEqual([t, false, true, true]); }
    for (const [t, out] of [["order ABKXQT is late", "order [number] is late"], ["Order number: kxjqwp", "Order number: [number]"], ["order no. A 448 213 is late", "order no. [number] is late"], ["ticket #77 is open", "ticket #[number] is open"], ["Ref 12-B", "Ref [number]"], ["my order hasn’t come", "my order hasn’t come"], ["my order number is wrong", "my order number is wrong"], ["Bestellnummer KXPQRT", "Bestellnummer [number]"], ["sort code 12-10-25", "sort code [number]"]]) expect([t, clean(t!)]).toEqual([t, out]);
  });
  it("are found in postal addresses", () => {
    for (const t of ["12 Baker Street", "Flat 3, 12b baker st", "Hauptstraße 12", "Lindenstr. 5a", "12 rue de Rivoli", "Calle Mayor 5", "Via Roma 10", "10115 Berlin", "London NW1 6XE", "Austin, TX 78701", "PO Box 1234", "1012 AB Amsterdam", "ul. Długa 7", "〒100-0001 東京都千代田区", "Kungsgatan 12"]) expect([t, clean(`It broke.\n${t}\nIt is late.`)]).toEqual([t, "It broke.\n[address]\nIt is late."]);
    loses("Send it to:\nSarah Khan\n12 Baker Street\nLondon", ["Sarah", "Khan", "Baker"], ["Send it to:"]);
    const long = `${"The parcel never came and nobody at the desk could say why. ".repeat(4)}I live at 12 Baker Street, London NW1 6XE. It was a gift.`;
    loses(long, ["Baker", "NW1"], ["The parcel never came", "It was a gift."]);
  });
  it("are found in links", () => {
    for (const [t, out] of [["https://shop.example/a?id=1&t=x", "https://shop.example/a"], ["https://shop.example/a#sarah", "https://shop.example/a"], ["https://shop.example/t/abcDEF123456xyz", "[link]"], ["www.shop.example/orders/448213", "[link]"], ["shop.example/track?no=1", "shop.example/track"], ["https://sarah:pw@shop.example/a", "[link]"], ["https://shop.example/a?mail=sarah@example.com", "https://shop.example/a"]]) expect([t, clean(`See ${t} now`)]).toEqual([t, `See ${out} now`]);
    expect(E.scrubSupport("https://shop.example/a?id=1").removed.links).toBe(1);
  });
  it("don't break the text's own lines", () => {
    const all = [{ asked: "It broke.\nThanks,\nSarah Khan", reply: "Hi Sarah,\nWe’ll send a new one by Friday.\n--\nTom" }, { asked: "Sarah: where is it?", reply: "Order #448213 is on its way." }];
    const back = E.readExchanges(clean(E.exchangesText(all)));
    expect(back.broken).toEqual([]);
    expect(back.exchanges).toEqual([{ asked: "It broke.\nThanks,\n[name]", reply: "Hi [name],\nWe’ll send a new one by Friday.\n--\n[name]" }, { asked: "[name]: where is it?", reply: "Order #[number] is on its way." }]);
    expect(clean("a\r\nHi Sarah,\r\nb")).toBe("a\r\nHi [name],\r\nb");
  });
});

it("a scrubbed text is accepted, whatever it was", () => {
  let seed = 7;
  const rand = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
  const bits = ["Hi ", "Dear Mr ", "Sarah", "Khan", "tom", " ", " ", "\n", "\n", "\r\n", "Thanks,", "Best", "regards", "--", "—", "- ", ": ", ":", ",", ".", "?", "#", "@", " at ", "(at)", " dot ", "example.com", ".com", "https://", "www.", "/", "?a=", "4242", "12", "7", "0", "+44", "(0)", "-", "2026-12-22", "14:30", "$", "€", "1,299.00", "order ", "ref", "account no. ", "Street", " Road ", "Hauptstraße ", "NW1 6XE", "10115 Berlin", "Via ", "GB29", "NWBK", "version ", "[name]", "[", "]", "[email]", "[number]", "[address]", "=== Exchange 1 ===", "--- reply ---", "\\", "王小明", "様", "你好，", "님", "x", "ext.", "\u200b", "\u00a0", "\u2028", "é", "٤٥", "😀", "Tel: ", "<", ">", "my name is ", "From: ", "wrote:", "and "];
  for (let i = 0; i < 20_000; i++) {
    const text = Array.from({ length: 1 + rand(24) }, () => bits[rand(bits.length)]!).join(""), once = E.scrubSupport(text);
    if (!E.scrubbed(once.text) || /undefined|NaN/.test(once.text)) expect([text, once.text, clean(once.text)]).toEqual([text, once.text, once.text]);
    if (once.text !== text) expect(Object.values(once.removed).some((n) => n > 0)).toBe(true);
  }
});

it("100,000 characters of anything take under half a second", () => {
  for (const unit of ["1 ", "1", "12 ", "1-", "4242 ", "a", "a ", "A1", "a.", "a@", "@", "a@a.", " at ", "Sarah ", "Hi ", "Hi Sarah ", "Hi\n", "Thanks\n", "Thanks,\n\n", "\n", " \n", "12 Baker ", "12 a ", "https://", "https://a.b/", "a.b/", "www.", "order ", "order #", "#", "GB29 ", "GB29 abcd ", "Sarah: ", "Sarah: a\n", "[10:32] ", "(", "+", ".", "-", "=", "=== a ===\n", "2026-12-22 ", "$1,", "1.2.", "王", "様", "\u0301", "<a", "x. ", "Str. ", "J. "]) {
    const text = unit.repeat(Math.ceil(100_000 / unit.length)).slice(0, 100_000), at = performance.now();
    const out = E.scrubSupport(text), took = performance.now() - at;
    expect([unit, took < 500 ? "fast" : took]).toEqual([unit, "fast"]);
    expect([unit, E.scrubbed(out.text)]).toEqual([unit, true]);
  }
});

it("what was removed is said in a line", () => {
  const none = { emails: 0, phones: 0, cards: 0, numbers: 0, addresses: 0, links: 0, names: 0 };
  expect(E.removedLine({ ...none, emails: 2, phones: 1, names: 3 })).toBe("Removed: 2 email addresses, 1 phone number, 3 names.");
  expect(E.removedLine({ emails: 1, phones: 2, cards: 1, numbers: 2, addresses: 2, links: 1, names: 1 })).toBe("Removed: 1 email address, 2 phone numbers, 1 card number, 2 other numbers, 2 postal addresses, 1 link, 1 name.");
  expect(E.removedLine(none)).toBe("Nothing personal was found.");
});
