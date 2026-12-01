import { describe, expect, it } from "vitest";
import * as nodeMail from "./mail.node";
import * as windowMail from "./mail";

// The Mac app's background window reads and writes mail with postal-mime and its own writer (mail.ts); Node with
// mailparser and nodemailer (mail.node.ts). Whatever one writes, the other must read the same; and both must read
// the same fields out of the messages the outreach engine sees (replies, bounces, spam reports, HTML-only mail).

const enc = new TextEncoder();
const crlf = (s: string) => enc.encode(s.replace(/\r?\n/g, "\r\n"));

const message = {
  from: { name: "Zoë Müller, CEO", address: "zoe@acme.example" },
  to: "lead@target.example",
  subject: "Quick question about Ünicode & long subjects that go on and on past the usual header line length of seventy-eight characters",
  text: `Hi Sam,\n\nA line with = signs and trailing space \nand a very long line ${"word ".repeat(40)}end.\n\n— Zoë`,
  messageId: "<abc.123@acme.example>",
  inReplyTo: "<prev@target.example>",
  references: ["<first@acme.example>", "<prev@target.example>"],
  date: new Date("2026-12-01T10:20:30Z"),
  headers: { "List-Unsubscribe": "<https://sync.example/o/t/u/tok>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
};

const fixtures: Record<string, Uint8Array> = {
  reply: crlf(`From: "Sam Lead" <sam@target.example>
To: Zoe <zoe@acme.example>, other@acme.example
Subject: =?UTF-8?Q?Re:_Quick_question_=C3=BC?=
Message-ID: <reply.1@target.example>
In-Reply-To: <abc.123@acme.example>
References: <first@acme.example>
 <abc.123@acme.example>
Date: Tue, 01 Dec 2026 11:00:00 +0000
Auto-Submitted: no
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: quoted-printable

Thanks, please stop emailing me.=0A=E2=80=94 Sam
`),
  htmlOnly: crlf(`From: Out Of Office <ooo@target.example>
To: zoe@acme.example
Subject: Away
Message-ID: <ooo.1@target.example>
Auto-Submitted: auto-replied
MIME-Version: 1.0
Content-Type: text/html; charset=utf-8

<html><head><style>p{}</style></head><body><p>I&#39;m away until <b>Monday</b>.</p><p>Back soon &amp; well.</p></body></html>
`),
  bounce: crlf(`From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>
To: zoe@acme.example
Subject: Delivery Status Notification (Failure)
Message-ID: <dsn.1@googlemail.com>
MIME-Version: 1.0
Content-Type: multipart/report; report-type=delivery-status; boundary="b1"

--b1
Content-Type: text/plain; charset=utf-8

Your message wasn't delivered to nobody@target.example.
--b1
Content-Type: message/delivery-status

Reporting-MTA: dns; googlemail.com

Final-Recipient: rfc822; nobody@target.example
Action: failed
Status: 5.1.1
--b1
Content-Type: text/rfc822-headers

Message-ID: <abc.123@acme.example>
Subject: Quick question
--b1--
`),
  spamReport: crlf(`From: feedback@yahoo.example
To: abuse@acme.example
Subject: FBL report
Message-ID: <fbl.1@yahoo.example>
MIME-Version: 1.0
Content-Type: multipart/report; report-type=feedback-report; boundary="b2"

--b2
Content-Type: text/plain

This is an email abuse report.
--b2
Content-Type: message/feedback-report

Feedback-Type: abuse
Original-Rcpt-To: <sam@target.example>
--b2--
`),
};

/** What the engine reads from a parsed message (mime.ts parseMime), with text whitespace evened out. */
function essentials(p: Awaited<ReturnType<typeof nodeMail.parseMail>>) {
  const td = new TextDecoder();
  return {
    messageId: p.messageId,
    inReplyTo: p.inReplyTo,
    references: p.references,
    from: p.from ? { address: p.from.address.toLowerCase(), name: p.from.name } : null,
    to: p.to.map((a) => a.address.toLowerCase()),
    subject: p.subject,
    text: p.text.replace(/\s+/g, " ").trim(),
    date: p.date?.toISOString() ?? null,
    autoSubmitted: p.headers["auto-submitted"] ?? null,
    contentType: p.headers["content-type"] ?? null,
    listUnsubscribe: p.headers["list-unsubscribe"] ?? null,
    parts: p.attachments
      .map((a) => ({ type: a.contentType, mentions: /Status: 5\.1\.1|Feedback-Type: abuse|<abc\.123@acme\.example>/.exec(td.decode(a.content))?.[0] ?? null }))
      .filter((a) => a.type.startsWith("message/") || a.type.startsWith("text/rfc822")),
  };
}

describe("@climbos/platform/mail in Node and in the window", () => {
  for (const [name, raw] of Object.entries(fixtures)) {
    it(`reads the ${name} fixture the same way`, async () => {
      const a = essentials(await nodeMail.parseMail(raw, { htmlToText: true }));
      const b = essentials(await windowMail.parseMail(raw, { htmlToText: true }));
      expect(b).toEqual(a);
    });
  }

  it("what the window writes, mailparser reads back exactly", async () => {
    const raw = await windowMail.composeMail(message);
    expect(new TextDecoder().decode(raw).split("\r\n").every((l) => l.length <= 998)).toBe(true);
    const p = await nodeMail.parseMail(raw);
    expect(p.from).toEqual(message.from);
    expect(p.subject).toBe(message.subject);
    expect(p.text.replace(/\r\n/g, "\n")).toBe(message.text);
    expect([p.messageId, p.inReplyTo, p.references]).toEqual([message.messageId, message.inReplyTo, message.references]);
    expect(p.date?.toISOString()).toBe(message.date.toISOString());
    expect(p.headers["list-unsubscribe"]).toBe("<https://sync.example/o/t/u/tok>");
    expect(p.headers["x-mailer"]).toBeUndefined();
  });

  it("text with HTML: both write multipart/alternative and both read the text part", async () => {
    const m = { ...message, html: '<p>Hi <b>Sam</b></p><img src="https://t.example/o.gif">' };
    for (const write of [windowMail.composeMail, nodeMail.composeMail]) {
      const raw = await write(m);
      for (const read of [windowMail.parseMail, nodeMail.parseMail]) {
        const p = await read(raw);
        expect(p.text.replace(/\r\n/g, "\n")).toBe(message.text);
        expect(p.headers["content-type"]).toMatch(/^multipart\/alternative; boundary=/);
      }
    }
  });

  it("what nodemailer writes, the window reads back the same", async () => {
    const raw = await nodeMail.composeMail(message);
    const a = essentials(await nodeMail.parseMail(raw));
    const b = essentials(await windowMail.parseMail(raw));
    expect(b).toEqual(a);
  });

  it("htmlToText keeps paragraphs and decodes entities, without scripts or styles", () => {
    expect(windowMail.htmlToText("<style>x{}</style><p>One&nbsp;&amp;&#x41;</p><script>bad()</script><ul><li>a</li><li>b</li></ul>")).toBe("One &A\n* a\n* b");
  });

  it("quoted-printable stays within 76 characters and encodes = and trailing spaces", () => {
    const qp = windowMail.quotedPrintable(`a=b \n${"é".repeat(60)}`);
    expect(qp.split("\r\n").every((l) => l.length <= 76)).toBe(true);
    expect(qp.startsWith("a=3Db=20\r\n")).toBe(true);
  });
});
