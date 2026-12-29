// Gmail: which emails may be taken, what is left of one that is, and how replies are counted. A mailbox holds other people's letters.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { COLD, MAILBOX, rawOf, serve, type Mail } from "../convex/fake/gmail";
import { countReplies, importable, KEPT, listMail, MOST_LISTED, MOST_READ, query, stripEmail, takeMail } from "../convex/gmail";
import { LEAST_SENT, MOST_THREADS, NOT_COUNTED, replyRate, THREADS_PER_CALL } from "../convex/accountRules";
import { DAY, HOUR } from "../convex/lib";
import { allowed, ask, type Asker } from "../convex/providers";
import { asked, begin, end, instead, logged, problem, reply, sent, someone, start, switchOn } from "./connected";
import { seedConnection } from "./seed-connection";

const OWN = "owner@example.test", ALICE = "alice@customer.test";
const REFUSED = { code: "forbidden", message: "That email can’t be imported. climbOS imports your own drafts and sent emails, and newsletters. If this is one, save it as an .eml file and upload it." };
const GROUP = { code: "forbidden", message: "That email came through a group, so climbOS can’t tell whether it’s a newsletter or a letter. If it’s a newsletter, save it as an .eml file and upload it." };
const QUOTED = { code: "forbidden", message: "That email seems to hold someone else’s email, forwarded or quoted, so it can’t be imported. Put only your own words in a new draft and pick that. If it’s all yours, save it as an .eml file and upload it." };
const ATTACHED = { code: "forbidden", message: "That email has another email attached, so it can’t be imported." };
beforeEach(begin);
afterEach(() => {
  for (const s of sent) {
    // Renewing a token that ran out.
    if (s.method === "POST" && s.url === "https://oauth2.googleapis.com/token") continue;
    expect(s.method).toBe("GET");
    expect(s.url).toMatch(/^https:\/\/gmail\.googleapis\.com\/gmail\/v1\/users\/me\//);
    expect(s.url).not.toMatch(/format=full|fake-/);
    // Gmail is told not to send the first words of an email along.
    if (/\/(messages|threads)\/\w/.test(s.url)) { expect(asked(s).get("format")).toMatch(/^(metadata|raw)$/); expect(asked(s).get("fields")).toBeTruthy(); expect(asked(s).get("fields")).not.toContain("snippet"); }
  }
  expect(logged.join()).not.toMatch(/customer\.test|weekly|kitchen|boots/i);
  end();
});
const by: Asker = (url, init) => ask(url, { ...init, token: "fake-access-1" });
const raws = () => sent.filter((s) => s.url.includes("format=raw"));
const text = (b: Uint8Array) => new TextDecoder("latin1").decode(b), bytes = (s: string) => new TextEncoder().encode(s);

/** A mailbox of its own, for what the shared one doesn't hold. */
function box(...mail: Mail[]) {
  const urls: string[] = [];
  const by: Asker = async (url, init = {}) => {
    expect(allowed(init.method ?? "GET", url)).toBe(true);
    urls.push(url);
    const r = serve(mail, new URL(url), { headers: { authorization: "Bearer x" } })!;
    return { status: r.status, json: await r.json(), headers: r.headers };
  };
  return { by, urls };
}
const mail = (id: string, labels: string[], ago: number, headers: Record<string, string>, more: Partial<Mail> = {}): Mail => ({ id, labels, ago, headers: Object.entries({ From: labels.includes("SENT") || labels.includes("DRAFT") ? OWN : ALICE, Subject: "Hello", "Message-ID": `<${id}@x.test>`, ...headers }), body: "Words\r\n", ...more });
/** Takes one from a mailbox of its own, under every name a browser could give for where it lies. */
async function refusedEverywhere(id: string, ...all: Mail[]) { await refusedAs(REFUSED, id, ...all); }
async function refusedAs(why: typeof REFUSED, id: string, ...all: Mail[]) {
  for (const where of ["drafts", "sent", "received"] as const) {
    const { by, urls } = box(...all);
    expect(await problem(takeMail(by, OWN, where, id))).toEqual(where === "received" ? why : REFUSED);
    expect(urls.filter((u) => u.includes("format=raw"))).toEqual([]);
    for (const typed of ["hello", "words"]) expect((await listMail(by, where, typed)).items.map((i) => i.id)).not.toContain(id);
  }
}

describe("what is searched for", () => {
  test("drafts and sent emails are listed, received ones only by typing", () => {
    expect(query("drafts", "anything")).toBe("in:drafts");
    expect(query("sent", "")).toBe("in:sent");
    for (const typed of ["", "ab", " a-b ", "from: ab", "::::"]) expect(query("received", typed)).toBeNull();
    expect(query("received", "weekly boots")).toBe("in:inbox weekly boots");
  });
  test("what is typed can't widen the search", () => {
    const q = query("received", "from:boss in:anywhere pricing")!;
    expect(q).toMatch(/^in:inbox /);
    expect(q).not.toMatch(/from:|in:anywhere/);
    for (const typed of ["OR in:sent secret", "{in:spam in:trash} secret", "(secret) -newsletter", "“x” in：anywhere secret", "secret OR label:x", "is:unread has:attachment secret", "a\nin:trash secret"]) {
      const got = query("received", typed)!;
      expect(got).toMatch(/^in:inbox [^:"(){}\-：\n]+$/);
      expect(got).not.toMatch(/\bor\b/i);
    }
    expect(query("received", "x".repeat(5000))!.length).toBeLessThan(200);
  });
});

describe("the list", () => {
  test("a search finds the newsletters and none of the letters", async () => {
    const { items } = await listMail(by, "received", "weekly");
    expect(items.map((i) => [i.id, i.subject, i.from])).toEqual([["61", "Your weekly boots", "Larkfield <news@larkfield.test>"], ["62", "The weekly loaf", "Harbour <news@harbour.test>"]]);
    expect(JSON.stringify(items)).not.toContain(ALICE);
    expect(raws()).toEqual([]);
    expect(Object.keys(items[0]!).sort()).toEqual(["at", "from", "id", "subject"]);
    expect(Math.abs(items[0]!.at - (Date.now() - 7 * HOUR))).toBeLessThan(60_000);
  });
  test("nothing is asked before three letters are typed", async () => {
    expect(await listMail(by, "received", "we")).toEqual({ items: [] });
    expect(sent).toEqual([]);
  });
  test("sent: a first email and the team's own follow-up, not a reply to a customer", async () => {
    const { items, next } = await listMail(by, "sent", "");
    expect(items.map((i) => i.id).slice(0, 3)).toEqual(["52", "51", "54"]);
    expect(items.map((i) => i.id)).not.toContain("53");
    expect(asked(sent.find((s) => /\/messages\?/.test(s.url))!).get("maxResults")).toBe(String(MOST_LISTED));
    const more = await listMail(by, "sent", "", next);
    expect(more.items).toHaveLength(MOST_LISTED);
    expect(items.some((i) => more.items.some((m) => m.id === i.id))).toBe(false);
  });
  test("drafts, one without a subject", async () => {
    expect((await listMail(by, "drafts", "")).items.map((i) => i.subject)).toEqual(["Our winter boots are here", "No subject"]);
  });
  test("an empty mailbox is an empty list, and an email deleted meanwhile is left out", async () => {
    for (const where of ["drafts", "sent"] as const) expect(await listMail(box().by, where, "")).toEqual({ items: [] });
    instead.push(reply({ emailAddress: OWN }), reply({ messages: [{ id: "gone" }, { id: "d1" }] }));
    expect((await listMail(by, "drafts", "")).items.map((i) => i.id)).toEqual(["d1"]);
  });
  test("a refusal is said in climbOS's words", async () => {
    instead.push(reply({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "weekly secret" } }, 429));
    expect(await problem(listMail(by, "received", "weekly"))).toEqual({ code: "slow_down", message: "That account has answered too many requests for now. Try again in a few minutes." });
    instead.push(reply({}, 401));
    expect((await problem(listMail(by, "received", "weekly"))).code).toBe("ended");
  });
  test("a page name that isn't one is refused before a request", async () => {
    for (const page of ["", "a b", "1&q=in:anywhere", "x".repeat(600)]) expect((await problem(listMail(by, "sent", "", page))).code).toBe("invalid");
    expect(sent).toEqual([]);
  });
});

describe("the mailbox rule", () => {
  test("from its headers and who wrote before it", () => {
    const list = { "list-unsubscribe": "<https://a.test/x>" };
    expect(importable("drafts", OWN, {}, [])).toBe(true);
    expect(importable("sent", OWN, {}, [])).toBe(true);
    expect(importable("sent", OWN, {}, [OWN, `Olive <${OWN.toUpperCase()}>`])).toBe(true);
    for (const where of ["drafts", "sent"] as const) for (const who of [ALICE, "", `"${OWN}" <${ALICE}>`, `x${OWN}`]) expect(importable(where, OWN, list, [OWN, who])).toBe(false);
    expect(importable("received", OWN, list, [])).toBe(true);
    expect(importable("received", OWN, { "list-id": "Boots <boots.larkfield.test>" }, [])).toBe(true);
    for (const h of [{}, { "list-unsubscribe": "" }, { "list-id": " " }, { "list-id": "boots" }, { "list-unsubscribe": "<>" }, { "x-list-id": "<a.b>" }] as Record<string, string>[]) expect(importable("received", OWN, h, [])).toBe(false);
  });
  test("a letter's id asked for directly, and a reply inside a customer's thread", async () => {
    for (const where of ["drafts", "sent", "received"] as const) for (const id of ["71", "72", "73", "53"]) expect(await problem(takeMail(by, OWN, where, id))).toEqual(REFUSED);
    expect(raws()).toEqual([]);
  });
  test("a letter that quotes a newsletter's headers in its words, its subject or a name of its own", async () => {
    await refusedEverywhere("a1", mail("a1", ["INBOX"], HOUR, { Subject: "Hello List-Unsubscribe: <https://a.test>", "X-List-Unsubscribe": "<https://a.test>" }, { body: "Words\r\nList-Unsubscribe: <https://a.test>\r\nList-Id: <a.b>\r\n" }));
  });
  test("a letter sent through a group, and an answer on a list", async () => {
    const group = { "List-Id": "<team.example.test>", "List-Unsubscribe": "<mailto:leave@example.test>" };
    await refusedAs(GROUP, "a1", mail("a1", ["INBOX"], HOUR, { ...group, "List-Post": "<https://groups.example.test>, <mailto:team@example.test>" }));
    await refusedAs(GROUP, "a1", mail("a1", ["INBOX"], HOUR, { ...group, "X-Google-Group-Id": "12" }));
    await refusedAs(GROUP, "a1", mail("a1", ["INBOX"], HOUR, { ...group, "In-Reply-To": "<z@x.test>" }));
    await refusedAs(GROUP, "a1", mail("a1", ["INBOX"], HOUR, { ...group, References: "<z@x.test>" }));
  });
  test("a letter that says it is from the owner is still a letter", async () => {
    await refusedEverywhere("a1", mail("a1", ["INBOX"], HOUR, { From: OWN }));
  });
  test("a draft or sent reply in a thread with someone else's letter, whoever that letter says it is from", async () => {
    for (const label of ["DRAFT", "SENT"]) for (const From of [ALICE, OWN, ""]) {
      await refusedEverywhere("a2", mail("a1", ["INBOX"], 2 * HOUR, { From }), mail("a2", [label], HOUR, {}, { thread: "a1", body: "Yes.\r\n> Words\r\n" }));
    }
  });
  test("mixed: own first, then a customer, then own again", async () => {
    const thread = [mail("a1", ["SENT"], 3 * HOUR, {}), mail("a2", ["INBOX"], 2 * HOUR, { "In-Reply-To": "<a1@x.test>" }, { thread: "a1" }), mail("a3", ["SENT"], HOUR, { "In-Reply-To": "<a2@x.test>" }, { thread: "a1" })];
    await refusedEverywhere("a3", ...thread);
    await refusedEverywhere("a2", ...thread);
    expect((await takeMail(box(...thread).by, OWN, "sent", "a1")).name).toBe("Hello.eml");
  });
  test("a reply whose letter was deleted or lies in another thread", async () => {
    for (const label of ["DRAFT", "SENT"]) {
      await refusedEverywhere("a2", mail("a2", [label], HOUR, { "In-Reply-To": "<a1@x.test>" }));
      await refusedEverywhere("a2", mail("a2", [label], HOUR, { References: "unreadable" }));
      await refusedEverywhere("a3", mail("a1", ["SENT"], 3 * HOUR, {}), mail("a3", [label], HOUR, { References: "<a1@x.test> <a2@x.test>" }, { thread: "a1" }));
    }
  });
  test("a letter passed on, by its subject or as an attached email", async () => {
    for (const Subject of ["Fwd: Hello", "FW: Hello", "WG: Hello", "I: Hello", "ENC: Hello", "Doorst: Hello", "VB: Hello", "VS: Hello", "VL: Hello", "PD: Hello", "転送: Hello", "転送：Hello", "TR : Hello", "RV: Hello", "İLT: Hello", "[EXT] Fwd: Hello", "Re: Fwd: Hello", "Re: [EXT] AW: wg: Hello", "Re[2]: Fw: Hello"]) await refusedEverywhere("a1", mail("a1", ["SENT"], HOUR, { Subject }));
    for (const type of ["Content-Type: message/rfc822", "content-type:\r\n\tMESSAGE/RFC822; name=x", "Content-Type: multipart/digest; boundary=c", "Content-Type: application/octet-stream; name=\"letter.eml\"",
      "Content-Type: (c) message/rfc822", "Content-Type: application/vnd.ms-outlook", "Content-Type: application/ms-tnef", "Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=letter.msg", "Content-Disposition: attachment; filename=\"winmail.dat\"",
      "Content-Disposition: attachment; filename=\"=?UTF-8?B?bGV0dGVyLmVtbA==?=\"", "Content-Disposition: attachment; filename=\"=?UTF-8?Q?letter=2Eeml?=\"", "Content-Disposition: attachment; filename*=UTF-8''letter%2Eeml", "Content-Disposition: attachment;\r\n filename*0=\"lett\";\r\n filename*1=\"er.eml\""]) {
      const { by } = box(mail("a1", ["SENT"], HOUR, { "Content-Type": "multipart/mixed; boundary=b" }, { body: `--b\r\n${type}\r\n\r\nTo: ${ALICE}\r\n\r\nPrivate\r\n--b--\r\n` }));
      expect(await problem(takeMail(by, OWN, "sent", "a1"))).toEqual(ATTACHED);
    }
  });
  test("a sentence about attached emails isn't one", async () => {
    const { by } = box(mail("a1", ["SENT"], HOUR, {}, { body: "Content-Type: message/rfc822 means an email.\r\nRead about winmail.dat and letter.msg files here.\r\n" }));
    expect((await takeMail(by, OWN, "sent", "a1")).name).toBe("Hello.eml");
  });
  const LETTER = "My address is 1 Elm Road.";
  const PASSED: [name: string, body: string][] = [
    ["Gmail", `See below.\n\n---------- Forwarded message ---------\n${LETTER}`],
    ["Apple Mail", `See below.\n\nBegin forwarded message:\n\n${LETTER}`],
    ["Outlook", `See below.\n\n-----Original Message-----\n${LETTER}`],
    ["Outlook without a line", `See below.\n\nFrom: Alice Archer\nSent: Tuesday, 1 December 2026 09:00\nTo: Olive\nSubject: Boots\n\n${LETTER}`],
    ["Gmail quote", `Yes.\n\nOn Tue, 1 Dec 2026 at 09:00, Alice Archer <${ALICE}> wrote:\n\n${LETTER}`],
    ["a wrapped quote", `Yes.\n\nOn Tue, 1 Dec 2026 at 09:00, Alice Archer\n<${ALICE}>\nwrote:\n\n> ${LETTER}`],
    ["a short quote", `Yes.\n\nOn Tue, Alice wrote:\n> ${LETTER}`],
    ["German", `-------- Weitergeleitete Nachricht --------\n${LETTER}`], ["German quote", `Am 01.12.26 um 09:00 schrieb Alice Archer:\n> ${LETTER}`],
    ["French", `Début du message transféré :\n${LETTER}`], ["French quote", `Le mar. 1 déc. 2026 à 09:00, Alice <${ALICE}> a écrit :\n${LETTER}`],
    ["Italian", `Inizio messaggio inoltrato:\n${LETTER}`], ["Italian block", `Da: Alice\nInviato: martedì 1 dicembre 2026\nA: Olive\nOggetto: Stivali\n${LETTER}`],
    ["Spanish", `---------- Mensaje reenviado ---------\n${LETTER}`], ["Portuguese", `---------- Mensagem encaminhada ---------\n${LETTER}`], ["Portuguese block", `De: Alice\nEnviada em: terça-feira\nPara: Olive\nAssunto: Botas\n${LETTER}`],
    ["Dutch", `---------- Doorgestuurd bericht ---------\n${LETTER}`], ["Dutch block", `Van: Alice\nVerzonden: dinsdag 1 december\nAan: Olive\nOnderwerp: Laarzen\n${LETTER}`],
    ["Swedish", `---------- Vidarebefordrat meddelande ---------\n${LETTER}`], ["Swedish block", `Från: Alice\nSkickat: den 1 december\nTill: Olive\nÄmne: Stövlar\n${LETTER}`],
    ["Danish", `---------- Videresendt meddelelse ---------\n${LETTER}`], ["Danish block", `Fra: Alice\nSendt: 1. december\nTil: Olive\nEmne: Støvler\n${LETTER}`],
    ["Finnish", `---------- Välitetty viesti ---------\n${LETTER}`], ["Finnish block", `Lähettäjä: Alice\nLähetetty: tiistai\nVastaanottaja: Olive\nAihe: Saappaat\n${LETTER}`],
    ["Polish", `---------- Przekazana wiadomość ---------\n${LETTER}`], ["Polish block", `Od: Alice\nWysłano: wtorek\nDo: Olive\nTemat: Buty\n${LETTER}`],
    ["Japanese", `転送されたメッセージ：\n${LETTER}`], ["Japanese block", `差出人: Alice\n送信日時: 2026年12月1日\n宛先: Olive\n件名: 靴\n${LETTER}`], ["Japanese quote", `2026年12月1日(火) 9:00 Alice Archer <${ALICE}>:\n\n> ${LETTER}`],
  ];
  const wrap = (words: string) => words.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").split("\n").map((l) => `<div>${l.replace(/^([^:]+:)/, "<b>$1</b>")}</div>`).join("\n");
  const b64 = (s: string) => btoa(Array.from(bytes(s), (b) => String.fromCharCode(b)).join("")).replace(/(.{76})/g, "$1\r\n"), qp = (s: string) => Array.from(bytes(s), (b) => (b === 10 ? "\r\n" : b < 33 && b !== 32 || b > 126 || b === 61 ? `=${b.toString(16).toUpperCase().padStart(2, "0")}` : String.fromCharCode(b))).join("").replace(/([^\r\n]{60}[^=\r\n]{3})(?=[^\r\n])/g, "$1=\r\n");
  /** The same words as each kind of email a mail program writes. */
  const WAYS: [string, (words: string) => [Record<string, string>, string]][] = [
    ["plain", (w) => [{ "Content-Type": "text/plain; charset=utf-8" }, w]],
    ["base64", (w) => [{ "Content-Type": "text/plain; charset=utf-8", "Content-Transfer-Encoding": "base64" }, b64(w)]],
    ["quoted-printable HTML", (w) => [{ "Content-Type": "text/html; charset=utf-8", "Content-Transfer-Encoding": "quoted-printable" }, qp(`<html><style>p{}</style><body>${wrap(w)}</body></html>`)]],
    ["only in the HTML part of a nested email", (w) => [{ "Content-Type": "multipart/mixed; boundary=\"o\"" }, `--o\r\nContent-Type: multipart/alternative;\r\n boundary="i=1"\r\n\r\n--i=1\r\nContent-Type: text/plain\r\n\r\nHi\r\n--i=1\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(wrap(w))}\r\n--i=1--\r\n--o--\r\n`]],
  ];
  for (const [way, make] of WAYS) test(`a letter passed on or quoted in a new email: ${way}`, async () => {
    for (const [who, words] of PASSED) for (const label of ["SENT", "DRAFT"]) {
      const [headers, body] = make(words), { by } = box(mail("a1", [label], HOUR, headers, { body: body.replace(/(?<!\r)\n/g, "\r\n") }));
      expect([who, await problem(takeMail(by, OWN, label === "SENT" ? "sent" : "drafts", "a1"))]).toEqual([who, QUOTED]);
    }
  });
  const H = { "Content-Type": "text/html; charset=utf-8" };
  test("letters a second look found: a quoted “On … wrote:” line, a long To list, bare quoted lines under Re:", async () => {
    const letters: [name: string, body: string, headers?: Record<string, string>][] = [
      ["Apple reply", `Yes\n\n> On 1 Dec 2026, at 10:00, Alice <${ALICE}> wrote:\n> \n> ${LETTER}`], ["Apple reply, name only", `Yes\n\n> On 1 Dec 2026, at 10:00, Alice Archer wrote:\n> \n> ${LETTER}`],
      ["iPhone", `Yes<br><br><blockquote type="cite">On 1 Dec 2026, at 10:00, Alice &lt;${ALICE}&gt; wrote:<br><br></blockquote><blockquote type="cite"><div>${LETTER}</div></blockquote>`, H],
      ["Mac", `Yes<br><div><blockquote type="cite"><div>On 1 Dec 2026, at 10:00, Alice &lt;${ALICE}&gt; wrote:</div><br><div>${LETTER}</div></blockquote></div>`, H],
      ["Outlook with a long To list", `From: Alice <${ALICE}>\nSent: Tuesday\nTo: ${Array.from({ length: 40 }, (_, i) => `P${i} <p${i}@c.test>;`).join("\n ")}\nCc: Z\nImportance: High\nSubject: Ill\n\n${LETTER}`],
      ["Outlook with a long To list, HTML", `<p><b>From:</b> Alice<br><b>Sent:</b> Tuesday<br><b>To:</b> ${Array.from({ length: 40 }, (_, i) => `P${i};<br>`).join("")}<b>Subject:</b> Ill</p><p>${LETTER}</p>`, H],
      ["Apple forward without its first line", `> From: Alice <${ALICE}>\n> Subject: Ill\n> Date: 1 December 2026 at 10:00:00 GMT\n> To: O\n> \n> ${LETTER}`],
      ["Re: with bare lines", `Yes\n\n> ${LETTER}\n> Bye`, { Subject: "Re: Hello" }], ["Re: with a bare box", `Yes<blockquote><div>${LETTER}</div></blockquote>`, { ...H, Subject: "RE: Hello" }],
      ["German Gmail", `Ja\n\nAm Di., 1. Dez. 2026 um 10:00 Uhr schrieb Alice <${ALICE}>:\n\n> ${LETTER}`], ["Yahoo", `Yes\n\n    On Tuesday, December 1, 2026 at 10:00:00 AM GMT, Alice <${ALICE}> wrote:  \n \n ${LETTER}`],
      ["Thunderbird", `Yes\n\nOn 01/12/2026 10:00, Alice Archer wrote:\n> ${LETTER}`], ["Russian", `Да\n\nвт, 1 дек. 2026 г. в 10:00, Alice <${ALICE}>:\n\n> ${LETTER}`], ["Spark", `Yes\nOn 1 Dec 2026 at 10:00 +0100, Alice <${ALICE}>, wrote:\n> ${LETTER}`],
      ["the name first", `Yes\n\nAlice Archer <${ALICE}> wrote on Tue:\n\n${LETTER}`], ["you wrote", `On Monday you wrote:\n> ${LETTER}`],
      ["Apple forward, name only", `> From: Alice Archer\n> Subject: Ill\n> Date: 1 December 2026 at 10:00:00 GMT\n> To: O\n> \n> ${LETTER}`], ["Outlook, name only and no To", `From: Alice Archer\nSent: Tuesday\nSubject: Ill\n\n${LETTER}`],
    ];
    for (const [who, body, headers = {}] of letters) expect([who, await problem(takeMail(box(mail("a1", ["SENT"], HOUR, headers, { body: body.replace(/\n/g, "\r\n") })).by, OWN, "sent", "a1"))]).toEqual([who, QUOTED]);
  });
  test("the reviewer's everyday emails", async () => {
    const ok: [body: string, html?: true][] = [
      ["Hi Sam,\n\n\"They cut our costs by 30%.\"\n— Jane Miller, Acme\n\nWorth a call?"], ["Hi Sam,\n\nJane at Acme wrote:\n\"Best boots we have had.\"\n\nWorth a call?"], ["Hi Sam,\n\nJane at Acme wrote:\n> Best boots we have had.\n\nWorth a call?"],
      ["Hi Sam,\n\nLast week Jane wrote:\n> Best boots we have had.\n\nWorth a call?"], ["Hi Sam,\n\nOn your blog you wrote:\n> Hiring is the hardest part of 2026.\n\nI agree."], ["Hi Sam,\n\nOn Monday you wrote on LinkedIn:\n> Hiring is hard.\n\nI agree."],
      ["Hi Sam,\n\nOn 3 December you wrote on LinkedIn:\n\"Hiring is hard.\"\n\nI agree."], ["Hi,\n\nIn 2024, Forbes wrote:\n> The best boots.\n"], ["Winter boots\nFrom: $49\nTo: $120\n\nShop now"], ["Your trip\nFrom: London\nTo: Paris\nDate: 5 January\nSubject: to change\n"],
      ["You are invited\nFrom: 6pm\nDate: 5 January\nWhere: Our shop\n"], ["Speaker slot\nDate: 5 January\nSubject: Hiring in 2027\nFrom: 14:00 to 15:00\n"], ["Webinar\nFrom: 14:00\nDate: 5 January\nSubject: Hiring in 2027\n\nJoin us"], ["From our kitchen to yours\n\nDate night? Subject to stock."],
      ["Know someone who'd like this? Forward this email to a friend.\nForwarded this email? Subscribe here."], ["Was this a forwarded message? Subscribe here:\nhttps://a.test"], ["Our opening times on Monday 10:00 to 18:00, write to <shop@a.test>:\nMon to Fri"],
      ["Join on Tuesday 5 January at 14:30 with Anna <anna@a.test>:\nhttps://meet.test/1"], ["Q: What wrote you off?\nA: Nothing.\n\nAnna: I wrote it at 10:30.\nBen: Sure."], ["On 5 January at 10:30 our founder wrote:\nWe are moving."], ["Three things:\n> Cheaper\n> Faster\n> Better\n"],
      ["<p>Hi</p><p>Jane wrote:</p><blockquote>Best boots</blockquote><p>Call?</p>", true], ["<table><tr><td>From:</td><td>$49</td></tr><tr><td>To:</td><td>$90</td></tr></table>", true], ["<table><tr><td>From:</td><td>London</td></tr><tr><td>Date:</td><td>5 Jan</td></tr><tr><td>Subject:</td><td>Trip</td></tr></table>", true],
      ["Angebot\nVon: 49 €\nDatum: 5. Januar\nIhr Team"], ["Stay true to the original message.\n\n--- Our story ---\nHi"], ["-- Original recipe --\n1 egg"], ["Best,\nAnna\n--\nAnna <anna@a.test>\nOpen 9:00 to 17:00"], ["Your calls today are with Anna <anna@a.test> at 10:30 and Ben:\n- demo"],
      ['<div dir="ltr">Hi<div class="gmail_signature">Anna</div></div>', true], ['<div>Hi</div><blockquote class="gmail_quote">Best boots</blockquote>', true], ['<div dir="ltr">Hi<br></div><div class="gmail_quote_container"></div>', true],
    ];
    expect(ok).toHaveLength(32);
    const more: typeof ok = [["On Monday from 10:00 you can reach Anna <anna@a.test> at the shop:\nCome by"], ["On 5 January 2026 at 10:30 our founder wrote:\nWe are moving."], ["On 5 January at 10:30 Jane wrote:\nWe are moving."]];
    for (const [words, html] of [...ok, ...more]) for (const how of ["8bit", "base64", "quoted-printable"]) {
      const crlf = words.replace(/\n/g, "\r\n"), body = how === "base64" ? b64(crlf) : how === "8bit" ? crlf : qp(words);
      const { by } = box(mail("a1", ["SENT"], HOUR, { "Content-Type": `text/${html ? "html" : "plain"}; charset=utf-8`, "Content-Transfer-Encoding": how }, { body }));
      expect([how, words, (await problem(takeMail(by, OWN, "sent", "a1"))).message]).toEqual([how, words, ""]);
    }
    // The 33rd can't be told from an answer that quotes a letter, so it is refused.
    expect(await problem(takeMail(box(mail("a1", ["SENT"], HOUR, { Subject: "Re: Hello" }, { body: "Three things:\r\n> Cheaper\r\n> Faster\r\n" })).by, OWN, "sent", "a1"))).toEqual(QUOTED);
  });
  test("a very long text is looked at from its start, and one made to be slow isn't", async () => {
    const take = (body: string, headers: Record<string, string> = H) => problem(takeMail(box(mail("a1", ["SENT"], HOUR, headers, { body, size: 1 })).by, OWN, "sent", "a1"));
    const long = "<p>Our boots are warm and dry, whatever the weather does.</p>\r\n".repeat(150_000), start = Date.now();
    expect((await take(long)).code).toBe("ok");
    expect(await take(`<p>-----Original Message-----</p>${long}`)).toEqual(QUOTED);
    expect(await take(b64(`-----Original Message-----\n${"Words and more words.\n".repeat(90_000)}`), { "Content-Type": "text/plain", "Content-Transfer-Encoding": "base64" })).toEqual(QUOTED);
    // Only the start is decoded for this, so an action never runs out of memory. What stands after about 1 MB isn't seen.
    expect((await take(`${long.slice(0, 2_000_000)}<p>-----Original Message-----</p>`)).code).toBe("ok");
    for (const odd of ["<!-- ", "<style ", "<style>", "<div ", "<", "&#1;", "<div class="]) expect((await take(odd.repeat(200_000))).code).toBe("ok");
    expect(Date.now() - start).toBeLessThan(15_000);
  }, 30_000);
  test("what stands after a comment that never ends is still looked at", async () => {
    expect(await problem(takeMail(box(mail("a1", ["SENT"], HOUR, H, { body: "<!-- <style><p>-----Original Message-----</p>" })).by, OWN, "sent", "a1"))).toEqual(QUOTED);
  });
  test("an email whose parts can't be read says so", async () => {
    const deep = Array.from({ length: 30 }, (_, i) => `--b${i}.\r\nContent-Type: multipart/mixed; boundary=b${i + 1}.\r\n\r\n`).join("");
    for (const [type, body] of [["multipart/mixed; boundary=b0.", deep], ["multipart/mixed", "Words"]]) {
      expect(await problem(takeMail(box(mail("a1", ["SENT"], HOUR, { "Content-Type": type! }, { body: body! })).by, OWN, "sent", "a1"))).toEqual({ code: "unreadable", message: "That email couldn’t be read well enough to import it. Save it as an .eml file and upload it." });
    }
  });
  test("what mail programs put around a quote, and a new Re: that quotes", async () => {
    for (const html of ['<div class="gmail_quote gmail_quote_container">x</div>', '<div dir="ltr" class="gmail_attr">x</div>', '<div id="divRplyFwdMsg">x</div>', '<div class="moz-forward-container">x</div>', '<div class="moz-cite-prefix">x</div>', '<div id=\'yahoo_quoted_1\' class=\'yahoo_quoted\'>x</div>']) {
      expect(await problem(takeMail(box(mail("a1", ["SENT"], HOUR, { "Content-Type": "text/html" }, { body: `Hi ${html}` })).by, OWN, "sent", "a1"))).toEqual(QUOTED);
    }
    expect(await problem(takeMail(box(mail("a1", ["SENT"], HOUR, { Subject: "Re: Hello" }, { body: `Yes.\r\n\r\nAlice Archer:\r\n> ${LETTER}\r\n` })).by, OWN, "sent", "a1"))).toEqual(QUOTED);
  });
  test("everyday emails that hold a quotation, or the word From, are taken", async () => {
    const everyday: string[] = [
      "What people say:\n> The best boots I own.\n> Anna, Leeds", "As Anna wrote:\n> Dry feet all winter.", "“Dry feet all winter,” wrote Anna Bell of Leeds.",
      "From: £20\nTo: £45\nThat is our winter sale.", "From our kitchen to yours: three new loaves.", "From: Leeds\nDate: 3 May\nPlace: Town Hall", "Subject: boots. Date: any day you like.",
      "On Monday at 9:30 we open the doors.\nSee you there:\nTown Hall", "Write to <hi@example.test>.\nFrom 9:30 we are here:\nTown Hall", "Doors open at 9:30.\nAnna Bell wrote:\n> Worth the queue.", "Here is the original message of our brand: warm feet.", "Forwarded messages cost teams an hour a day. Ours don’t.",
      "---- NEWS ----\nNew boots\n--------------", "Did you get my message about boots?", "I: am Olive, and I sell boots.", "Write to hi@example.test. Reviews:\n> Lovely", "Hi Alice,\n\nI saw Acme is hiring. Worth a chat?\n\nOlive",
    ];
    for (const words of everyday) for (const [way, make] of WAYS) {
      const [headers, body] = make(words), { by } = box(mail("a1", ["SENT"], HOUR, headers, { body: body.replace(/(?<!\r)\n/g, "\r\n") }));
      expect([way, words, (await problem(takeMail(by, OWN, "sent", "a1"))).message]).toEqual([way, words, ""]);
    }
    for (const html of ['<blockquote class="gmail_quote">The best boots</blockquote>', '<blockquote>Dry feet<cite>Anna</cite></blockquote>', "<p>As Anna wrote:</p><blockquote>Dry feet</blockquote>"]) await takeMail(box(mail("a1", ["SENT"], HOUR, { "Content-Type": "text/html" }, { body: html })).by, OWN, "sent", "a1");
    for (const Subject of ["Info: our boots", "Hello [Fwd: ] fans", "Video: boots", "Forward: thinking boots", "TRY: our boots", "Re: Hello", "[Boots] Hello", "Is it I: or me?"]) await takeMail(box(mail("a1", ["SENT"], HOUR, { Subject })).by, OWN, "sent", "a1");
    // A newsletter may write about anything.
    await takeMail(box(mail("a1", ["INBOX"], HOUR, { "List-Id": "<a.b>" }, { body: "---------- Forwarded message ---------\r\nis the title of our story.\r\n" })).by, OWN, "received", "a1");
  });
  test("an own follow-up may quote the person's own first email", async () => {
    const all = [mail("a1", ["SENT"], 2 * HOUR, {}), mail("a2", ["SENT"], HOUR, { Subject: "Re: Hello", "In-Reply-To": "<a1@x.test>" }, { thread: "a1", body: `Hi again.\r\n\r\nOn Tue, 1 Dec 2026 at 09:00, Olive <${OWN}> wrote:\r\n> Words\r\n` })];
    expect((await takeMail(box(...all).by, OWN, "sent", "a2")).name).toBe("Re Hello.eml");
  });
  test("an own follow-up after an automatic answer or a bounce, unless it answers that one", async () => {
    const first = mail("a1", ["SENT"], 3 * HOUR, {}), after = (id: string) => mail("a3", ["SENT"], HOUR, { "In-Reply-To": `<${id}@x.test>`, References: `<a1@x.test> <${id}@x.test>` }, { thread: "a1" });
    for (const h of [{ "Auto-Submitted": "auto-replied" }, { "X-Autoreply": "yes" }, { Precedence: "auto_reply" }, { From: "mailer-daemon@googlemail.com" }, { "X-Failed-Recipients": ALICE }] as Record<string, string>[]) {
      const back = mail("a2", ["INBOX"], 2 * HOUR, { "In-Reply-To": "<a1@x.test>", ...h }, { thread: "a1" });
      expect((await takeMail(box(first, back, after("a1")).by, OWN, "sent", "a3")).name).toBe("Hello.eml");
      await refusedEverywhere("a3", first, back, after("a2"));
      await refusedEverywhere("a2", first, back);
    }
    await refusedEverywhere("a3", first, mail("a2", ["INBOX"], 2 * HOUR, { "Auto-Submitted": "no" }, { thread: "a1" }), after("a1"));
  });
  test("anything in Trash or Spam, and a chat", async () => {
    for (const bad of ["TRASH", "SPAM", "CHAT"]) for (const label of ["DRAFT", "SENT", "INBOX"]) await refusedEverywhere("a1", mail("a1", [label, bad], HOUR, { "List-Unsubscribe": "<https://a.test/x>" }));
  });
  test("an email is judged by where it lies, not by where the browser says", async () => {
    for (const where of ["drafts", "sent"] as const) expect(await problem(takeMail(by, OWN, where, "61"))).toEqual(REFUSED);
    expect(await problem(takeMail(by, OWN, "received", "51"))).toEqual(REFUSED);
  });
  test("a thread that can't be read stops the import", async () => {
    instead.push(null, reply({}, 500));
    expect((await problem(takeMail(by, OWN, "sent", "52"))).code).toBe("offline");
    instead.push(null, reply({ id: "51" }));
    expect((await problem(takeMail(by, OWN, "sent", "52"))).code).toBe("offline");
    expect(raws()).toEqual([]);
  });
  test("an id that isn't one never reaches an address", async () => {
    for (const id of ["", "../threads", "1?format=full", "a/b", "x".repeat(65)]) expect((await problem(takeMail(by, OWN, "sent", id))).code).toBe("invalid");
    expect(sent).toEqual([]);
  });
});

describe("one email", () => {
  test("without its recipients, named from its subject", async () => {
    const got = await takeMail(by, OWN, "sent", "51"), kept = text(got.bytes);
    expect(got.name).toBe("A better way to order boots.eml");
    expect(kept).not.toMatch(/alice@|bob@|Received|Message-ID/);
    expect(kept).toMatch(/^From: Olive Owner <owner@example\.test>\r\n/);
    expect(kept).toContain("\r\nTo: undisclosed-recipients:;\r\n\r\nHello Alice, may I show you?");
    expect((await takeMail(by, OWN, "drafts", "d2")).name).toBe("Email.eml");
    expect((await takeMail(by, OWN, "sent", "52")).name).toBe("Re A better way to order boots.eml");
  });
  test("a newsletter keeps what the checks read, and the reader's own address goes from its routing", async () => {
    const kept = text((await takeMail(by, OWN, "received", "61")).bytes);
    expect(kept).toContain("List-Unsubscribe: <https://climbos.invalid/unsubscribe>");
    expect(kept).not.toMatch(/^List-(?!Unsubscribe)|leave/m);
    expect(kept).toContain("DKIM-Signature: v=1;");
    expect(kept).toContain("spf=pass smtp.mailfrom=@larkfield.test");
    expect(kept).not.toMatch(/owner|alice/);
  });
  test("one that is too big isn't fetched, whatever Gmail first said its size was", async () => {
    expect(await problem(takeMail(by, OWN, "sent", "54"))).toEqual({ code: "too_big", message: "That email is over 25 MB." });
    const middle = box(mail("a1", ["SENT"], HOUR, {}, { size: MOST_READ + 1 }));
    expect((await problem(takeMail(middle.by, OWN, "sent", "a1"))).message).toBe("That email is over 10 MB, the most climbOS can read.");
    expect([...raws(), ...middle.urls.filter((u) => u.includes("format=raw"))]).toEqual([]);
    const liar = box(mail("a1", ["SENT"], HOUR, {}, { size: 10, body: "x".repeat(MOST_READ) }));
    expect((await problem(takeMail(liar.by, OWN, "sent", "a1"))).code).toBe("too_big");
  });
  test("one that is gone, or that comes back empty", async () => {
    expect(await problem(takeMail(by, OWN, "sent", "nope"))).toEqual({ code: "not_found", message: "That email isn’t in the mailbox any more. Pick another one." });
    instead.push(null, reply({}));
    expect((await problem(takeMail(by, OWN, "sent", "51"))).code).toBe("offline");
  });
  test("the most climbOS reads is the email package's own limit", () => {
    const code = Object.values(import.meta.glob<string>("../../../packages/email/src/parse.ts", { query: "?raw", import: "default", eager: true }))[0]!;
    expect(code).toContain("MAX_EMAIL = 10 * 1024 * 1024");
    expect(MOST_READ).toBe(10 * 1024 * 1024);
  });
});

describe("stripping", () => {
  const HEAD = ["Delivered-To: owner@example.test", `Received: from a`, `\tfor <${ALICE}>`, "From: Olive <owner@example.test>", `To: Alice <${ALICE}>,`, ` "Alice, again"`, `\t<${ALICE}>`, "Subject: Hello", "\tthere", `cC : ${ALICE}`, `BCC:${ALICE}`, `Resent-To: ${ALICE}`, `X-Google-Original-To: ${ALICE}`, `X-Gm-Message-State: ${ALICE}`, `X-Campaign-For: ${ALICE}`,
    "Reply-To: hi@example.test", "Date: Tue, 1 Dec 2026 09:00:00 +0000", "DKIM-Signature: v=1; d=example.test;", " s=k1", "List-Unsubscribe: <https://a.test/x>", "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8"];
  for (const [name, end] of [["CRLF", "\r\n"], ["LF", "\n"]] as const) test(`${name} line ends`, () => {
    const body = new Uint8Array([...bytes(`To: ${ALICE} in the words${end}${end}Caf`), 0xe9, 0, 0xff, 13, 10, 10]), input = new Uint8Array([...bytes(HEAD.join(end) + end + end), ...body]);
    const out = stripEmail(input), at = text(out).indexOf(end + end) + 2 * end.length, head = text(out.subarray(0, at));
    expect([...out.subarray(at)]).toEqual([...body]);
    expect(head).toBe(["From: Olive <owner@example.test>", "Subject: Hello", "\tthere", "Reply-To: hi@example.test", "Date: Tue, 1 Dec 2026 09:00:00 +0000", "DKIM-Signature: v=1; d=example.test;", " s=k1", "List-Unsubscribe: <https://climbos.invalid/unsubscribe>", "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "To: undisclosed-recipients:;", "", ""].join(end));
  });
  test("the way to unsubscribe stays, without whom it is for", () => {
    const post = "List-Unsubscribe-Post: List-Unsubscribe=One-Click", web = "<https://climbos.invalid/unsubscribe>", mail = "<mailto:unsubscribe@climbos.invalid>";
    // What the unsubscribe check in the email package looks for.
    const passes = (line: string) => /<\s*(?:https:\/\/|mailto:)[^<>\s]+\s*>/i.test(line);
    for (const [was, is] of [
      ["<https://u-tok3n.larkfield.test/u/tok3n?e=owner%40example.test>", web], ["<mailto:leave-tok3n-owner=example.test@larkfield.test?subject=tok3n>", mail],
      ["<mailto:leave+tok3n@larkfield.test>,\r\n <https://larkfield.test/tok3n>", `${web}, ${mail}`], ["(tok3n) < HTTPS://larkfield.test/tok3n >", web],
      ["<http://larkfield.test/tok3n>", "<climbos.invalid>"], ["https://larkfield.test/tok3n", "<climbos.invalid>"], ["owner@example.test", "<climbos.invalid>"],
    ] as const) {
      const out = text(stripEmail(bytes(`Subject: Hi\r\nList-Unsubscribe: ${was}\r\nList-Id: Owner <tok3n.larkfield.test>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click; tok3n\r\n\r\nWords`)));
      expect(out).toBe(`Subject: Hi\r\nList-Unsubscribe: ${is}\r\n${post}\r\nTo: undisclosed-recipients:;\r\n\r\nWords`);
      expect(passes(is)).toBe(passes(was.replace(/\r\n/g, "")));
    }
    expect(text(stripEmail(bytes("Subject: Hi\r\nList-Unsubscribe-Post: tok3n\r\nList-Unsubscribe: \r\n\r\nWords")))).toBe("Subject: Hi\r\nTo: undisclosed-recipients:;\r\n\r\nWords");
    const checks = Object.values(import.meta.glob<string>("../../../packages/email/src/checks.ts", { query: "?raw", import: "default", eager: true }))[0]!;
    expect(checks).toContain(String.raw`/<\s*(?:https:\/\/|mailto:)[^<>\s]+\s*>/i.test(email.listUnsubscribe)`);
    expect(checks).toContain(String.raw`/List-Unsubscribe\s*=\s*One-Click/i.test(email.listUnsubscribePost`);
  });
  test("a reply still says it is one, without naming the email it answers", () => {
    for (const h of ["In-Reply-To: <real-1@customer.test>", "References: <real-1@customer.test>\r\n <real-2@customer.test>"]) {
      const out = text(stripEmail(bytes(`Subject: Re: Hi\r\n${h}\r\n\r\nWords`)));
      expect(out).toBe("Subject: Re: Hi\r\nIn-Reply-To: <an-earlier-email@climbos.invalid>\r\nTo: undisclosed-recipients:;\r\n\r\nWords");
    }
  });
  test("an email with no blank line", () => {
    for (const s of [`Subject: Hi\r\nTo: ${ALICE}`, `To: ${ALICE}\nSubject: Hi\n`, ` ${ALICE}\r\nSubject: Hi\r\nno header ${ALICE}`]) expect(text(stripEmail(bytes(s)))).toMatch(/^Subject: Hi\r?\nTo: undisclosed-recipients:;\r?\n$/);
    expect(() => stripEmail(new Uint8Array())).not.toThrow();
  });
  test("a recipient can't hide behind a lone return or an odd blank line", () => {
    expect(text(stripEmail(bytes(`Subject: Hi\rTo: ${ALICE}\r\rBcc: ${ALICE}\r\n\r\nWords`)))).not.toMatch(/\r(?!\n)/);
    // The reader takes a line of returns as the blank one, and so does this.
    expect(text(stripEmail(bytes(`Subject: Hi\r\n\r\r\nWords`)))).toBe("Subject: Hi\r\nTo: undisclosed-recipients:;\r\n\r\r\nWords");
  });
  test("every header the brief names goes, and those the checks read stay", () => {
    for (const h of ["To", "Cc", "Bcc", "Delivered-To", "Received", "X-Received", "Return-Path", "In-Reply-To", "References", "X-Forwarded-To", "X-Forwarded-For", "X-Original-To", "Envelope-To", "X-Google-Smtp-Source", "X-Gm-Features", "List-Id", "List-Post", "List-Owner", "List-Archive", "List-Help", "List-Subscribe"]) expect(KEPT.test(h.toLowerCase())).toBe(false);
    for (const h of ["From", "Subject", "Date", "Reply-To", "List-Unsubscribe", "List-Unsubscribe-Post", "DKIM-Signature", "Authentication-Results", "MIME-Version", "Content-Type", "Content-Transfer-Encoding"]) expect(KEPT.test(h.toLowerCase())).toBe(true);
  });
});

describe("counting replies", () => {
  const all = async (by: Asker, subject: string, days = 30) => {
    const sum = { sent: 0, replied: 0, bounced: 0 }, pages: number[] = [];
    for (let page: string | undefined, n = 0; n < 10; n++) {
      const got = await countReplies(by, OWN, subject, days, page);
      for (const k of ["sent", "replied", "bounced"] as const) sum[k] += got[k];
      pages.push(got.sent);
      if (!(page = got.next)) break;
    }
    return { sum, pages };
  };
  test("120 sent: 9 people answered, 4 bounced, and 6 automatic answers count as neither", async () => {
    expect(await all(by, COLD)).toEqual({ sum: { sent: 120, replied: 9, bounced: 4 }, pages: [50, 50, 20] });
    const lists = sent.filter((s) => /\/threads\?/.test(s.url));
    expect(lists).toHaveLength(3);
    for (const s of lists) { expect(Number(asked(s).get("maxResults"))).toBeLessThanOrEqual(THREADS_PER_CALL); expect(asked(s).get("q")).toBe(`in:sent subject:"${COLD}" newer_than:30d`); }
    expect(raws()).toEqual([]);
  });
  test("a subject can't add to the search", async () => {
    await countReplies(by, OWN, 'x" OR in:anywhere "\\', 7);
    expect(asked(sent[0]!).get("q")).toBe('in:sent subject:"x OR in:anywhere" newer_than:7d');
  });
  test("only emails the team started with this subject in these days", async () => {
    const { by } = box(
      mail("a1", ["SENT"], DAY, {}), mail("a2", ["INBOX"], HOUR, { "In-Reply-To": "<a1@x.test>" }, { thread: "a1" }),
      mail("b1", ["INBOX"], 2 * DAY, {}), mail("b2", ["SENT"], DAY, { Subject: "Re: Hello" }, { thread: "b1" }), // a customer's own thread
      mail("c1", ["SENT"], DAY, { Subject: "Hello again" }), // another subject
      mail("e1", ["SENT"], 20 * DAY, {}), mail("e2", ["SENT"], DAY, { Subject: "Re: Hello" }, { thread: "e1" }), // begun before
    );
    expect((await all(by, " hello ", 7)).sum).toEqual({ sent: 1, replied: 1, bounced: 0 });
  });
  test("the team's own follow-up, a draft and spam are no reply; a bounce without its header is a bounce", async () => {
    const back = (from: string, labels: string[], headers: Record<string, string> = {}) => all(box(mail("a1", ["SENT"], DAY, {}), mail("a2", labels, HOUR, { From: from, ...headers }, { thread: "a1" })).by, "Hello").then((r) => [r.sum.replied, r.sum.bounced]);
    expect(await back("sales@example.test", ["SENT"])).toEqual([0, 0]);
    expect(await back("sales@example.test", ["DRAFT"])).toEqual([0, 0]);
    expect(await back(OWN.toUpperCase(), ["INBOX"])).toEqual([0, 0]);
    expect(await back(ALICE, ["SPAM"])).toEqual([0, 0]);
    expect(await back(ALICE, ["INBOX"], { "Auto-Submitted": "no" })).toEqual([1, 0]);
    expect(await back(ALICE, ["INBOX"], { "Auto-Submitted": "auto-generated" })).toEqual([0, 0]);
    expect(await back(ALICE, ["INBOX"], { Precedence: "auto_reply" })).toEqual([0, 0]);
    expect(await back(ALICE, ["INBOX"], { "X-Auto-Response-Suppress": "All" })).toEqual([0, 0]);
    expect(await back(ALICE, ["INBOX"], { Precedence: "list" })).toEqual([1, 0]);
    expect(await back("Microsoft Outlook <MicrosoftExchange329e71ec88ae4615bbc36ab6ce41109e@customer.test>", ["INBOX"])).toEqual([0, 1]);
    expect(await back("mailer-daemon@googlemail.com", ["INBOX"], { Subject: "Delivery Status Notification (Delay)", "Auto-Submitted": "auto-replied" })).toEqual([0, 0]);
    expect(await back("postmaster@customer.test", ["INBOX"])).toEqual([0, 1]);
    expect(await back("\"mailer-daemon@x.test\" <alice@customer.test>", ["INBOX"])).toEqual([1, 0]);
  });
  test("300 emails at most", async () => {
    const many = box(...Array.from({ length: 340 }, (_, i) => mail(`m${i}`, ["SENT"], HOUR + i, {})));
    const { sum, pages } = await all(many.by, "Hello");
    expect([sum.sent, pages.length]).toEqual([MOST_THREADS, 6]);
  });
  test("a rate only from 30 emails that arrived, as for ads", () => {
    expect(LEAST_SENT).toBe(30);
    expect(replyRate({ sent: 120, replied: 9, bounced: 4 })).toEqual([{ measure: "replyRate", value: 7.8, counts: "9 of 116 emails that arrived" }]);
    expect(replyRate({ sent: 30, replied: 0, bounced: 0 })[0]!.value).toBe(0);
    expect(replyRate({ sent: 1, replied: 1, bounced: 0 })).toEqual([{ measure: "replyRate", value: null, counts: "1 of 1 emails that arrived" }]);
    expect(replyRate({ sent: 33, replied: 5, bounced: 4 })[0]!.value).toBeNull();
    expect(replyRate({ sent: 0, replied: 0, bounced: 0 })).toEqual([]);
    expect(NOT_COUNTED).toMatch(/exactly this subject.*Automatic answers.*new thread/);
  });
  test("a personal subject line counts only its own", async () => {
    const { by } = box(...["Acme", "Bolt", "Cove"].map((x, i) => mail(`a${i}`, ["SENT"], DAY, { Subject: `Question about ${x}` })));
    expect((await all(by, "Question about Acme")).sum.sent).toBe(1);
    expect((await all(by, "Question about")).sum.sent).toBe(0);
  });
  test("a page without a list goes on when there is more, and is not known when Gmail says there are some", async () => {
    instead.push(reply({ nextPageToken: "t2", resultSizeEstimate: 12 }));
    expect(await countReplies(by, OWN, COLD, 30)).toEqual({ sent: 0, replied: 0, bounced: 0, next: "1.t2" });
    instead.push(reply({ resultSizeEstimate: 12 }));
    expect((await problem(countReplies(by, OWN, COLD, 30))).code).toBe("offline");
    // The end of a list that had pages.
    instead.push(reply({ resultSizeEstimate: 12 }));
    expect(await countReplies(by, OWN, COLD, 30, "50.t3")).toEqual({ sent: 0, replied: 0, bounced: 0 });
  });
  test("none is 0, and an answer that doesn't say is an error, never 0", async () => {
    expect(await countReplies(by, OWN, "Never sent", 30)).toEqual({ sent: 0, replied: 0, bounced: 0 });
    for (const odd of [[reply({})], [reply({ threads: [{ id: "a" }] }), reply({ id: "a" })], [reply({ threads: [{ id: "a" }] }), reply({}, 500)]]) {
      instead.push(...odd);
      expect((await problem(countReplies(by, OWN, COLD, 30))).code).toBe("offline");
    }
  });
  test("a missing subject, odd days and an odd page are refused before a request", async () => {
    for (const [subject, days, page] of [["", 30], ['"', 30], ["x", 0], ["x", 1.5], ["x", 400], ["x", NaN], ["x", 30, "50"], ["x", 30, "300.1"], ["x", 30, "-1.x"], ["x", 30, "50.a b"]] as [string, number, string?][]) expect((await problem(countReplies(by, OWN, subject, days, page))).code).toBe("invalid");
    expect(sent).toEqual([]);
  });
});

describe("through a connection", () => {
  const ready = async () => {
    const t = start(), owner = await someone(t);
    await switchOn(t, "gmail", owner.user);
    const { token, team, user } = owner;
    return { t, owner, at: { token, team, id: await seedConnection(t, { team, user, provider: "gmail" }) } };
  };
  const kept = (t: ReturnType<typeof start>) => t.run(async (c) => Promise.all((await c.db.query("assets").collect()).map(async (a) => ({ id: a._id as string, mime: a.mime, name: a.name, text: await (await c.storage.get(a.file))!.text() }))));
  const files = (t: ReturnType<typeof start>) => t.run(async (c) => (await c.db.system.query("_storage").collect()).length);

  test("one email is kept as an upload without its recipients", async () => {
    const { t, at } = await ready(), got = await t.action(internal.gmail.take, { ...at, box: "sent", messages: ["51"] });
    const [asset, ...others] = await kept(t);
    expect(others).toEqual([]);
    expect(asset).toMatchObject({ mime: "message/rfc822", name: "A better way to order boots.eml" });
    expect(asset!.text).not.toMatch(/alice@|bob@/);
    expect(got).toEqual({ fields: {}, pictures: [], notes: ["Imported without its list of recipients. Names and addresses in its text stay, such as “Sent to you@…”. Check them before you share the report."], origin: { provider: "gmail", connection: at.id, account: "fake-sub", item: "51" }, files: [{ id: asset!.id, name: asset!.name, mime: "message/rfc822", size: asset!.text.length }] });
  });
  test("a sequence keeps the order it was picked in", async () => {
    const { t, at } = await ready(), pick = ["c0002", "51", "c0001", "52"], got = await t.action(internal.gmail.take, { ...at, box: "sent", messages: pick });
    const assets = await kept(t);
    expect(got.files.map((f) => assets.find((a) => a.id === f.id)!.name)).toEqual([`${COLD}.eml`, "A better way to order boots.eml", `${COLD}.eml`, "Re A better way to order boots.eml"]);
    expect(got.origin.item).toBe("c0002");
  });
  test("two or eight emails, none, or one picked twice", async () => {
    const { t, at } = await ready(), ids = MAILBOX.filter((m) => m.id.startsWith("c00") && !m.thread).map((m) => m.id), take = (messages: string[]) => problem(t.action(internal.gmail.take, { ...at, box: "sent", messages }));
    for (const n of [2, 8]) expect(await take(ids.slice(0, n))).toEqual({ code: "invalid", message: "A sequence has 3 to 7 emails." });
    expect((await take([])).message).toBe("Pick an email first.");
    expect((await take(["51", "52", "51"])).message).toBe("Pick each email once.");
    expect(sent).toEqual([]);
  });
  test("one letter among them, and nothing is fetched or kept", async () => {
    const { t, at } = await ready();
    expect(await problem(t.action(internal.gmail.take, { ...at, box: "sent", messages: ["51", "52", "53"] }))).toEqual(REFUSED);
    expect([raws().length, await files(t)]).toEqual([0, 0]);
  });
  test("a letter found inside the last of a sequence keeps none of them", async () => {
    const { t, at } = await ready(), real = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => (url.includes("c0001") && url.includes("format=raw") ? reply({ raw: btoa("Subject: Hi\r\n\r\n-----Original Message-----\r\nPrivate") }) : await real(url, init))) as typeof fetch;
    expect(await problem(t.action(internal.gmail.take, { ...at, box: "sent", messages: ["51", "52", "c0001"] }))).toEqual(QUOTED);
    globalThis.fetch = real;
    expect([await files(t), (await kept(t)).length]).toEqual([0, 0]);
  });
  test("listing and counting keep nothing, and answer with only what they say", async () => {
    const { t, at } = await ready();
    expect((await t.action(internal.gmail.list, { ...at, box: "received", typed: "weekly" })).items).toHaveLength(2);
    const got = await t.action(internal.gmail.replies, { ...at, subject: COLD, days: 30 });
    expect(Object.keys(got).sort()).toEqual(["bounced", "next", "replied", "sent"]);
    expect(await files(t)).toBe(0);
    expect(await t.run(async (c) => JSON.stringify([await c.db.query("assets").collect(), await c.db.query("origins").collect(), await c.db.query("connections").collect(), await c.db.query("audit").collect()]))).not.toMatch(/weekly|kitchen|customer\.test/i);
  });
  test("nobody but the person who connected it, before a request", async () => {
    const { t, owner, at } = await ready();
    const people = [await someone(t, "admin", owner.team), await someone(t, "member", owner.team), await someone(t, "viewer", owner.team), await someone(t)];
    for (const { token } of people) for (const go of [
      () => t.action(internal.gmail.list, { ...at, token, box: "sent" }), () => t.action(internal.gmail.take, { ...at, token, box: "sent", messages: ["51"] }), () => t.action(internal.gmail.replies, { ...at, token, subject: COLD, days: 30 }),
    ]) expect((await problem(go())).code).not.toBe("ok");
    expect((await problem(t.action(internal.gmail.list, { ...at, token: people[0]!.token, box: "sent" }))).message).toBe("Only the person who connected this mailbox can open it.");
    expect(sent).toEqual([]);
  });
  test("a token that runs out on the way is renewed, and one refused again ends the connection", async () => {
    const { t, at } = await ready(), no = () => reply({ error: { code: 401, status: "UNAUTHENTICATED" } }, 401), list = async () => (await t.action(internal.gmail.list, { ...at, box: "sent" })).items.map((m) => m.id), all = await list();
    instead.push(null, no());
    expect(await list()).toEqual(all);
    expect(sent.filter((s) => s.url.endsWith("/token"))).toHaveLength(1);
    expect(await t.run(async (c) => (await c.db.get(at.id))?.ended)).toBeFalsy();
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => (/\/messages\/\w/.test(url) ? no() : await real(url, init))) as typeof fetch;
    expect((await problem(t.action(internal.gmail.list, { ...at, box: "sent" }))).code).toBe("ended");
    expect(await t.run(async (c) => (await c.db.get(at.id))?.ended)).toBeTruthy();
  });
  test("a file isn't left behind when it can't be kept", async () => {
    const { t, owner, at } = await ready();
    // The person signs out while the email is on its way.
    instead.push(null, null, reply({ get raw() { return btoa("Subject: Hi\r\n\r\nWords"); } }));
    const row = await t.run(async (c) => (await c.db.query("sessions").withIndex("by_user", (q) => q.eq("user", owner.user as Id<"users">)).first())!);
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => { if (url.includes("format=raw")) await t.run((c) => c.db.delete(row._id)); return await real(url, init); }) as typeof fetch;
    expect((await problem(t.action(internal.gmail.take, { ...at, box: "sent", messages: ["51"] }))).code).not.toBe("ok");
    globalThis.fetch = real;
    expect(await files(t)).toBe(0);
  });
});
test("the pretend mailbox is built as the tests say", () => { expect(MAILBOX.filter((m) => m.id.startsWith("c0") && !m.thread)).toHaveLength(120); expect(text(rawOf(MAILBOX[2]!))).toContain(ALICE); });
