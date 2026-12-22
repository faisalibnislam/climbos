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
    for (const t of ["It came on 2026-12-22", "It came on 22/12/2026, not 24.12.2026", "On 2026-12-22 14:30 it broke", "Between 2026-12-22 and 2026-12-24", "I paid $1,299.00", "I paid 1.299,00 € and £45.50", "It cost 120000 yen", "USD 12500 was charged", "version 14.2.1", "on iOS 18.2.1 and Chrome 126.0.6478.127", "Open 09:30-17:00 every day", "from 2025-2026", "a 1920x1080 screen", "a 10000mAh battery", "<script>alert(1)</script>", "Where is my refund?", "Hi, my order hasn’t come", "Hello, I need help", "Thanks for your help", "I had to drive for 2 hours", "It left 3 days ago via DHL", "I ordered 2 shirts and 3 hats", "Room 101", "My order arrived broken", "The account is locked", "1) unplug it\n2) wait 30 seconds", "Is it 3-4 days?", "See https://shop.example/help/returns."]) expect([t, clean(t)]).toEqual([t, t]);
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

describe("a name found once", () => {
  it("goes everywhere in the text, over all exchanges", () => {
    loses("Hi Sarah,\nyour parcel left today, Sarah. We put Sarah's name on it, and Sarah’s number.", ["Sarah"], ["Hi [name],", "today, [name].", "[name]'s name", "[name]’s number"]);
    loses(E.exchangesText([{ asked: "It broke.\n\nThanks,\nJosé Núñez-Ortega", reply: "José is right. Mr Ortega wrote that Jose will call, and NÚÑEZ-ORTEGA is on the label." }, { asked: "Did José call?", reply: "Yes." }]), ["José", "Jose ", "Ortega", "ORTEGA"], ["is right.", "will call", "is on the label"]);
    loses("Guten Tag Herr Weißmüller,\nwir haben es geprüft. Weißmüller steht auf dem Paket.", ["Weißmüller"], ["wir haben es geprüft", "steht auf dem Paket"]);
    loses("田中様\nお荷物は田中のお名前で届きます。", ["田中"], ["お荷物は", "お名前で届きます"]);
    loses("Bonjour Élodie,\nle colis d’Élodie est parti.", ["Élodie"], ["le colis d’[name] est parti."]);
    loses("Hallo Petra,\nPetra Schulz bekommt ein neues Paket.", ["Petra", "Schulz"], ["bekommt ein neues Paket."]);
    loses("sarah_k: it broke\nAgent: We called Sarah.", ["Sarah", "sarah"], ["We called [name]."]);
  });
  it("goes only as a whole word with a capital", () => {
    expect(clean("Hi Ann,\nAnnual plans and an annex. Ann, it ships today.")).toBe("Hi [name],\nAnnual plans and an annex. [name], it ships today.");
    expect(clean("Hi Bean,\nyour bean grinder is here.")).toBe("Hi [name],\nyour bean grinder is here.");
    // The job under a signature isn't somebody's name.
    loses("The Design is odd.\n\nBest,\nSarah Khan\nHead of Design", ["Sarah", "Khan"], ["The Design is odd."]);
  });
  it("stays where it can be an everyday word", () => {
    expect(clean("Hi Will,\nWill it ship today? Will you wait? It ships today, Will.")).toBe("Hi [name],\nWill it ship today? Will you wait? It ships today, [name].");
    expect(clean("Hi Mark,\nMark the box and send it back, Mark!\nThanks, Grace")).toBe("Hi [name],\nMark the box and send it back, [name]!\nThanks, [name]");
    expect(clean("Dear Grace Miller,\nthere is a Grace period of 3 days. Grace Miller signed for it.")).toBe("Dear [name],\nthere is a Grace period of 3 days. [name] signed for it.");
    expect(clean("Hello May,\nit comes in May. In May, we close.")).toBe("Hello [name],\nit comes in May. In May, we close.");
    expect(clean("Hallo Herr Koch,\nder Koch ist da.")).toBe("Hallo [name],\nder Koch ist da.");
  });
});

describe("the end of a letter", () => {
  it("keeps its words and loses the name under them", () => {
    for (const end of ["Best wishes,", "Kind regards,", "Best regards", "Warm regards,", "With best wishes,", "All the best,", "Beste Grüße", "Viele Grüße,", "Herzliche Grüße", "Liebe Grüße", "Mit freundlichen Grüßen", "Bien cordialement", "Bien cordialement,", "Cordialement,", "Un cordial saludo,", "Saludos cordiales", "Met vriendelijke groet,", "Cordiali saluti"]) {
      expect(clean(`It broke.\n\n${end}\nJess Miller`)).toBe(`It broke.\n\n${end}\n[name]`);
      expect(clean(`It broke.\n\n${end}`)).toBe(`It broke.\n\n${end}`);
    }
    loses("It broke.\n\nBest wishes,\nJess Miller\nCustomer Care\nBeanline Ltd", ["Jess", "Miller"], ["Best wishes,", "Beanline Ltd"]);
    loses("Es ist kaputt.\n\nBeste Grüße\nPetra Schulz\nLeiterin Einkauf", ["Petra", "Schulz"], ["Beste Grüße"]);
  });
  it("loses a name with the job on the same line", () => {
    expect(clean("On s’en occupe.\n\nCordialement,\nKarim, service client")).toBe("On s’en occupe.\n\nCordialement,\n[name], service client");
    expect(clean("We’ll look into it.\n\nKarim, service client")).toBe("We’ll look into it.\n\n[name], service client");
    expect(clean("We’ll look into it.\nJess Miller, Support")).toBe("We’ll look into it.\n[name], Support");
    expect(clean("We looked.\nSorry, no support")).toBe("We looked.\nSorry, no support");
  });
});

describe("clear signs of a name", () => {
  it("are people who say who they are", () => {
    for (const [t, out] of [["Hello, this is David Greenbaum and it broke", "Hello, this is [name] and it broke"], ["This is David from flat 3", "This is [name] from flat 3"], ["I'm Sarah Khan, I ordered twice", "I'm [name], I ordered twice"], ["I’m Sarah, I ordered twice", "I’m [name], I ordered twice"], ["Hi, Sarah Khan here. It broke", "Hi, [name] here. It broke"], ["Hola, soy María Fernanda López y no llegó", "Hola, soy [name] y no llegó"], ["Hola, soy María López.", "Hola, soy [name]."], ["Guten Tag, ich bin Petra Schulz und warte", "Guten Tag, ich bin [name] und warte"], ["Bonjour, je suis Paul Martin", "Bonjour, je suis [name]"]] as const) expect([t, clean(t)]).toEqual([t, out]);
    for (const t of ["This is Broken", "this is what I got", "I'm British and I live here", "I'm not sure", "I'm Disappointed", "ich bin Kunde seit 2020", "soy cliente desde 2020", "je suis déçu", "Nothing here.", "Is anyone here?", "this is the second time"]) expect(clean(t)).toBe(t);
  });
  it("are a title in front", () => {
    for (const [t, out] of [["I gave it to your neighbour Mrs Patel today", "I gave it to your neighbour [name] today"], ["Wir haben Herr Weißmüller gefragt", "Wir haben [name] gefragt"], ["Le colis de M. Lefèvre est parti", "Le colis de [name] est parti"], ["Lo recogió la Sra. Gómez ayer", "Lo recogió la [name] ayer"], ["Ask Dr. Khan about it", "Ask [name] about it"]] as const) expect([t, clean(t)]).toEqual([t, out]);
    for (const t of ["I bought size M. Please change it", "meine Frau wartet", "I miss London", "Meine Frau und ich"]) expect(clean(t)).toBe(t);
  });
  it("are a greeting after the speaker, and the speaker with a job", () => {
    expect(clean("[10:03] Tom: Hi Sarah!")).toBe("[10:03] [name]: Hi [name]!");
    expect(clean("Agent: Hello Sarah, how can I help?")).toBe("Agent: Hello [name], how can I help?");
    expect(clean("[10:03] Tom (Support): Hi there\n[10:04] Sarah: hi\n[10:05] Tom (Support): Tom again")).toBe("[10:03] [name] (Support): Hi there\n[10:04] [name]: hi\n[10:05] [name] (Support): [name] again");
  });
  it("are a name alone on a line with a comma", () => {
    expect(clean("Sarah,\nyour parcel left today.")).toBe("[name],\nyour parcel left today.");
    expect(clean("Sadly it broke,\nand the lid too.")).toBe("Sadly it broke,\nand the lid too.");
    expect(clean("Hello,\nyour parcel left.")).toBe("Hello,\nyour parcel left.");
  });
  it("aren't one-word labels in an instruction", () => {
    for (const t of ["Router: reboot it", "Bluetooth: turn it on", "Tip: hold it for 5 seconds", "Answer: it is on its way", "Try this.\nThermostat: turn it off\nBoiler: turn it on", "Two ways:\nUpdate\nReconnect"]) expect(clean(t)).toBe(t);
  });
});

describe("secrets with a label", () => {
  it("lose the value and keep the label", () => {
    for (const [t, out] of [["My password was Tulip!2024.", "My password was [number]."], ["password=Tulip2024", "password=[number]"], ["Password: correcthorse", "Password: [number]"], ["PIN: 4471", "PIN: [number]"], ["my pin is 4471, thanks", "my pin is [number], thanks"], ["CVV 123", "CVV [number]"], ["the one-time code is 90 21 7", "the one-time code is [number]"], ["OTP 4821", "OTP [number]"], ["Your verification code: 4821", "Your verification code: [number]"], ["Passwort: Geheim99", "Passwort: [number]"], ["mein Kennwort ist Blume7", "mein Kennwort ist [number]"], ["mot de passe : Tulipe!7", "mot de passe : [number]"], ["mi contraseña es Rosa2024", "mi contraseña es [number]"], ["passcode is tom@home1", "passcode is [number]"]] as const) expect([t, clean(t)]).toEqual([t, out]);
    for (const [t, out] of [["date of birth: 14/03/1987", "date of birth: [number]"], ["DOB 14.03.87", "DOB [number]"], ["Born 12/03/1984", "Born [number]"], ["born on 3 March 1987 in Leeds", "born on [number] in Leeds"], ["my birthday is March 3rd, 1987", "my birthday is [number]"], ["geboren am 12.04.1961", "geboren am [number]"], ["geboren am 12. April 1961", "geboren am [number]"], ["née le 3 mai 1980", "née le [number]"], ["fecha de nacimiento: 3 de mayo de 1980", "fecha de nacimiento: [number]"]] as const) expect([t, clean(t)]).toEqual([t, out]);
  });
  it("leave ordinary sentences alone", () => {
    for (const t of ["My password is wrong", "I reset my password twice", "The password was not accepted", "Use the link to choose a new password.", "Your PIN is on the card", "Enter the PIN 3 times", "The password needs 8 characters", "It was ordered on 14/03/2026", "It came on 3 May 2026", "Password: [number]"]) expect(clean(t)).toBe(t);
  });
});

it("an address in a Japanese paragraph takes its own sentence only", () => {
  expect(clean("お問い合わせありがとうございます。〒150-0002 東京都渋谷区渋谷2-1-1に送りました。明日届きます！ご不明な点はありますか？")).toBe("お問い合わせありがとうございます。[address]明日届きます！ご不明な点はありますか？");
});

it("a scrubbed text is accepted, whatever it was", () => {
  let seed = 7;
  const rand = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
  const bits = ["Will", "Will ", "Grace, ", "this is ", "I'm ", " here", "Mrs ", "M. ", "password: ", "PIN ", "born on ", " 3 May 1987", "Tom (Support): ", "Router: ", ", Support", "Best wishes,", "Beste Grüße", "'s ", "。", "様", "田中", "Hi ", "Dear Mr ", "Sarah", "Khan", "tom", " ", " ", "\n", "\n", "\r\n", "Thanks,", "Best", "regards", "--", "—", "- ", ": ", ":", ",", ".", "?", "#", "@", " at ", "(at)", " dot ", "example.com", ".com", "https://", "www.", "/", "?a=", "4242", "12", "7", "0", "+44", "(0)", "-", "2026-12-22", "14:30", "$", "€", "1,299.00", "order ", "ref", "account no. ", "Street", " Road ", "Hauptstraße ", "NW1 6XE", "10115 Berlin", "Via ", "GB29", "NWBK", "version ", "[name]", "[", "]", "[email]", "[number]", "[address]", "=== Exchange 1 ===", "--- reply ---", "\\", "王小明", "様", "你好，", "님", "x", "ext.", "\u200b", "\u00a0", "\u2028", "é", "٤٥", "😀", "Tel: ", "<", ">", "my name is ", "From: ", "wrote:", "and "];
  for (let i = 0; i < 20_000; i++) {
    const text = Array.from({ length: 1 + rand(24) }, () => bits[rand(bits.length)]!).join(""), once = E.scrubSupport(text);
    if (!E.scrubbed(once.text) || /undefined|NaN/.test(once.text)) expect([text, once.text, clean(once.text)]).toEqual([text, once.text, once.text]);
    if (once.text !== text) expect(Object.values(once.removed).some((n) => n > 0)).toBe(true);
  }
});

it("100,000 characters of anything take under half a second", () => {
  for (const unit of ["田様", "田中様 田中", "Sarah, ", "Sarah,\n", "Hi Aa,\n", "Mr Aa ", "this is Aa Bb ", "Aa here ", "password: a ", "password ", "PIN 12 ", "born on 3 May ", "Aa (Support): ", "Aa's ", "Aa-", "a'", "Hi Sarah,\nSarah Khan Sarah ", "。1", "1 ", "1", "12 ", "1-", "4242 ", "a", "a ", "A1", "a.", "a@", "@", "a@a.", " at ", "Sarah ", "Hi ", "Hi Sarah ", "Hi\n", "Thanks\n", "Thanks,\n\n", "\n", " \n", "12 Baker ", "12 a ", "https://", "https://a.b/", "a.b/", "www.", "order ", "order #", "#", "GB29 ", "GB29 abcd ", "Sarah: ", "Sarah: a\n", "[10:32] ", "(", "+", ".", "-", "=", "=== a ===\n", "2026-12-22 ", "$1,", "1.2.", "王", "様", "\u0301", "<a", "x. ", "Str. ", "J. "]) {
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
