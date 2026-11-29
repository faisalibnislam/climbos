// Gmail and Outlook clients against a fake fetch: request shapes, MIME, and
// how a thread's headers become replied / bounced. Nothing reaches Google or
// Microsoft.
import { describe, expect, it } from "vitest";
import {
  buildMime,
  classifyThread,
  gmailProvider,
  mintMessageId,
  outlookProvider,
  ReconnectError,
  refreshAccessToken,
  RejectedError,
  type FetchLike,
  type OutgoingMail,
} from "./own-mailbox";

const mail: OutgoingMail = {
  fromName: "Ann at Acme",
  fromAddress: "ann@acme.co.uk",
  to: "bob@smile.co.uk",
  subject: "Quick question for Smile Dental",
  body: "Hi Bob,\n\nCafé time?\n\n--\nAnn",
  messageId: "<m1@acme.co.uk>",
  references: [],
  unsubscribeUrl: "https://climbos.app/u/abc",
  date: new Date("2026-12-02T10:00:00Z"),
};

function fakeFetch(answers: { status?: number; body?: unknown }[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const a = answers.shift() ?? { status: 200, body: {} };
    return new Response(a.body === undefined ? null : JSON.stringify(a.body), { status: a.status ?? 200 });
  };
  return { f, calls };
}

const decode = (raw: string, enc: "base64url" | "base64") => Buffer.from(raw, enc).toString("utf8");

describe("MIME", () => {
  it("writes plain-text UTF-8 with threading and one-click unsubscribe headers", () => {
    const mime = buildMime({ ...mail, references: ["<m0@acme.co.uk>", "<m1@acme.co.uk>"], messageId: "<m2@acme.co.uk>", subject: "Re: Café" });
    const [head, body] = mime.split("\r\n\r\n");
    expect(head).toContain("From: Ann at Acme <ann@acme.co.uk>");
    expect(head).toContain("To: bob@smile.co.uk");
    expect(head).toContain(`Subject: =?UTF-8?B?${Buffer.from("Re: Café").toString("base64")}?=`);
    expect(head).toContain("Message-ID: <m2@acme.co.uk>");
    expect(head).toContain("In-Reply-To: <m1@acme.co.uk>");
    expect(head).toContain("References: <m0@acme.co.uk> <m1@acme.co.uk>");
    expect(head).toContain("List-Unsubscribe: <https://climbos.app/u/abc>");
    expect(head).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
    expect(head).toContain("Date: Wed, 02 Dec 2026 10:00:00 +0000");
    expect(Buffer.from(body!.replace(/\r\n/g, ""), "base64").toString("utf8")).toBe("Hi Bob,\r\n\r\nCafé time?\r\n\r\n--\r\nAnn");
  });

  it("keeps headers on one line and quotes awkward names", () => {
    const mime = buildMime({ ...mail, fromName: "Smith, Ann\r\nBcc: x@y.z", subject: "Hi\r\nBcc: x@y.z" });
    expect(mime).not.toMatch(/\r\nBcc:/);
    expect(mime).toContain('From: "Smith, Ann Bcc: x@y.z" <ann@acme.co.uk>');
    expect(() => buildMime({ ...mail, to: "not an address" })).toThrow(RejectedError);
    expect(mintMessageId("ann@acme.co.uk")).toMatch(/^<[0-9a-f-]{36}@acme\.co\.uk>$/);
  });
});

describe("reading a thread", () => {
  it("finds replies, skips our own and automatic ones, and spots bounces", () => {
    expect(classifyThread([{ from: "Ann <ann@acme.co.uk>", date: null }], "ann@acme.co.uk")).toEqual({ kind: "none" });
    expect(
      classifyThread(
        [
          { from: "Ann <ann@acme.co.uk>", date: "1" },
          { from: "Bob <bob@smile.co.uk>", date: "2", subject: "Out of office" },
          { from: "Bob <bob@smile.co.uk>", date: "3", autoSubmitted: "auto-replied" },
          { from: "Bob <bob@smile.co.uk>", date: "4", subject: "Re: Quick question" },
        ],
        "ANN@acme.co.uk",
      ),
    ).toEqual({ kind: "replied", at: "4" });
    expect(classifyThread([{ from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", date: "5" }], "ann@acme.co.uk")).toEqual({ kind: "bounced", at: "5" });
    expect(classifyThread([{ from: "Microsoft Outlook <MicrosoftExchange329e71ec88ae4615bbc36ab6ce41109e@acme.co.uk>", date: "6", subject: "Undeliverable: Hi" }], "ann@acme.co.uk")).toMatchObject({ kind: "bounced" });
  });
});

describe("Gmail", () => {
  it("sends raw MIME, in the thread for a follow-up, and reads back the Message-ID", async () => {
    const { f, calls } = fakeFetch([
      { body: { id: "g1", threadId: "t1" } },
      { body: { payload: { headers: [{ name: "Message-ID", value: "<gmail-1@mail.gmail.com>" }] } } },
    ]);
    const p = gmailProvider("access", "ann@acme.co.uk", f);
    expect(await p.send(mail, null)).toEqual({ messageId: "<gmail-1@mail.gmail.com>", threadRef: "t1" });
    expect(calls[0]!.url).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer access");
    const sent = JSON.parse(String(calls[0]!.init.body)) as { raw: string; threadId?: string };
    expect(sent.threadId).toBeUndefined();
    expect(decode(sent.raw, "base64url")).toContain("Subject: Quick question for Smile Dental");
    expect(calls[1]!.url).toContain("/messages/g1?format=metadata&metadataHeaders=Message-ID");

    const again = fakeFetch([{ body: { id: "g2", threadId: "t1" } }, { status: 500 }]);
    await gmailProvider("access", "ann@acme.co.uk", again.f).send({ ...mail, references: ["<gmail-1@mail.gmail.com>"] }, "t1");
    expect(JSON.parse(String(again.calls[0]!.init.body)).threadId).toBe("t1");
  });

  it("reads thread headers only (format=metadata), and maps errors", async () => {
    const { f, calls } = fakeFetch([
      { body: { messages: [{ internalDate: "1764669600000", payload: { headers: [{ name: "From", value: "Bob <bob@smile.co.uk>" }, { name: "Subject", value: "Re: Hi" }] } }] } },
    ]);
    const t = await gmailProvider("access", "ann@acme.co.uk", f).thread("t1", []);
    expect(calls[0]!.url).toMatch(/\/threads\/t1\?format=metadata&metadataHeaders=From&metadataHeaders=Date/);
    expect(t).toEqual({ threadRef: "t1", messages: [{ from: "Bob <bob@smile.co.uk>", date: "2025-12-02T10:00:00.000Z", subject: "Re: Hi", autoSubmitted: undefined, contentType: undefined }] });
    await expect(gmailProvider("x", "a@b.co", fakeFetch([{ status: 401 }]).f).send(mail, null)).rejects.toThrow(ReconnectError);
    await expect(gmailProvider("x", "a@b.co", fakeFetch([{ status: 403, body: { error: { message: "Request had insufficient authentication scopes." } } }]).f).send(mail, null)).rejects.toThrow(ReconnectError);
    await expect(gmailProvider("x", "a@b.co", fakeFetch([{ status: 400 }]).f).send(mail, null)).rejects.toThrow(RejectedError);
  });
});

describe("Outlook", () => {
  it("sends base64 MIME to sendMail, then finds the conversation in Sent Items", async () => {
    const { f, calls } = fakeFetch([{ status: 202 }, { body: { value: [{ id: "o1", conversationId: "conv-1" }] } }]);
    const sent = await outlookProvider("access", "ann@acme.co.uk", f).send(mail, null);
    expect(sent).toEqual({ messageId: "<m1@acme.co.uk>", threadRef: "conv-1" });
    expect(calls[0]!.url).toBe("https://graph.microsoft.com/v1.0/me/sendMail");
    expect((calls[0]!.init.headers as Record<string, string>)["content-type"]).toBe("text/plain");
    expect(decode(String(calls[0]!.init.body), "base64")).toContain("Message-ID: <m1@acme.co.uk>");
    expect(decodeURIComponent(calls[1]!.url)).toContain("/mailFolders/sentitems/messages?$filter=internetMessageId eq '<m1@acme.co.uk>'");
  });

  it("reads the conversation's senders and subjects (Mail.ReadBasic)", async () => {
    const { f, calls } = fakeFetch([{ body: { value: [{ from: { emailAddress: { name: "Bob", address: "bob@smile.co.uk" } }, receivedDateTime: "2026-12-02T11:00:00Z", subject: "RE: Hi" }] } }]);
    const t = await outlookProvider("access", "ann@acme.co.uk", f).thread("conv'1", []);
    expect(decodeURIComponent(calls[0]!.url)).toContain("$filter=conversationId eq 'conv''1'&$select=from,receivedDateTime,subject");
    expect(t?.messages).toEqual([{ from: "Bob <bob@smile.co.uk>", date: "2026-12-02T11:00:00Z", subject: "RE: Hi" }]);
  });
});

describe("token refresh", () => {
  it("asks Google and Microsoft for an access token, keeps a rotated Microsoft refresh token, and spots revoked grants", async () => {
    const g = fakeFetch([{ body: { access_token: "ga" } }]);
    expect(await refreshAccessToken("gmail", "rt", { clientId: "id", clientSecret: "s" }, g.f)).toEqual({ accessToken: "ga" });
    expect(g.calls[0]!.url).toBe("https://oauth2.googleapis.com/token");
    expect(String(g.calls[0]!.init.body)).toContain("grant_type=refresh_token");

    const m = fakeFetch([{ body: { access_token: "ma", refresh_token: "rt2" } }]);
    expect(await refreshAccessToken("outlook", "rt", { clientId: "id", clientSecret: "s" }, m.f)).toEqual({ accessToken: "ma", refreshToken: "rt2" });
    expect(m.calls[0]!.url).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/token");
    expect(decodeURIComponent(String(m.calls[0]!.init.body)).replace(/\+/g, " ")).toContain("scope=openid email offline_access https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/Mail.ReadBasic");

    await expect(refreshAccessToken("gmail", "rt", { clientId: "id", clientSecret: "s" }, fakeFetch([{ status: 400, body: { error: "invalid_grant" } }]).f)).rejects.toThrow(ReconnectError);
  });
});
