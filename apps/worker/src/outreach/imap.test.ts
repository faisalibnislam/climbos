// The SMTP side of imap.ts against a real (tiny) SMTP server on this
// computer: nodemailer signs in, hands over the exact MIME the engine built
// with its envelope, and refusals are told apart (wrong password, refused
// recipient, connection lost after the message was handed over). Plus the
// connection rules: TLS on 465/993, STARTTLS elsewhere, plain text only to
// this computer. Nothing leaves 127.0.0.1.
import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ProviderError, ReconnectError, RejectedError } from "../tasks/own-mailbox";
import { connectionOptions, envelopeRecipients, imapClient } from "./imap";
import { buildMime } from "./mime";

type Session = { auth: string | null; from: string | null; to: string[]; data: string };

/** A minimal ESMTP server: EHLO, AUTH PLAIN, MAIL, RCPT, DATA, QUIT. */
function smtpServer(opts: { password: string; refuse?: string; dropAfterData?: boolean }) {
  const sessions: Session[] = [];
  const server: Server = createServer((sock: Socket) => {
    const s: Session = { auth: null, from: null, to: [], data: "" };
    let inData = false;
    let buf = "";
    const say = (line: string) => sock.write(`${line}\r\n`);
    say("220 localhost ESMTP test");
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      while (true) {
        if (inData) {
          const end = buf.indexOf("\r\n.\r\n");
          if (end < 0) return;
          s.data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          sessions.push(s);
          if (opts.dropAfterData) {
            sock.destroy();
            return;
          }
          say("250 2.0.0 queued");
          continue;
        }
        const nl = buf.indexOf("\r\n");
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const cmd = line.toUpperCase();
        if (cmd.startsWith("EHLO")) sock.write("250-localhost\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n");
        else if (cmd.startsWith("AUTH PLAIN")) {
          const [, user, pass] = Buffer.from(line.split(" ")[2] ?? "", "base64").toString("utf8").split("\u0000");
          if (pass === opts.password) {
            s.auth = user ?? null;
            say("235 2.7.0 Authentication successful");
          } else say("535 5.7.8 Authentication credentials invalid");
        } else if (cmd.startsWith("MAIL FROM:")) {
          s.from = /<([^>]*)>/.exec(line)?.[1] ?? null;
          say("250 2.1.0 OK");
        } else if (cmd.startsWith("RCPT TO:")) {
          const to = /<([^>]*)>/.exec(line)?.[1] ?? "";
          if (opts.refuse && to === opts.refuse) say("550 5.1.1 No such user");
          else {
            s.to.push(to);
            say("250 2.1.5 OK");
          }
        } else if (cmd === "DATA") {
          inData = true;
          say("354 Go ahead");
        } else if (cmd === "QUIT") {
          say("221 Bye");
          sock.end();
        } else if (cmd === "RSET" || cmd === "NOOP") say("250 OK");
        else say("502 Not implemented");
      }
    });
    sock.on("error", () => undefined);
  });
  return new Promise<{ port: number; sessions: Session[]; close: () => Promise<void> }>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      resolve({ port, sessions, close: () => new Promise((r) => server.close(() => r())) });
    }),
  );
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

const mail = () => buildMime({ fromName: "Ann at Acme", fromAddress: "box@send.example.com", to: "ann@smile.co.uk", subject: "Hello", text: "Hi Ann", messageId: "<m1@send.example.com>", unsubscribeUrl: "https://sync.example/o/abc/u/v1.x" });

// nodemailer against a local SMTP server; in the window the shell sends (src-tauri/src/mail.rs has the same checks).
describe.skipIf(!!process.env.CLIMBOS_TEST_WINDOW_MAIL)("SMTP over the wire", () => {
  it("signs in and hands over exactly the engine's message with its envelope", async () => {
    const srv = await smtpServer({ password: "app-pw" });
    closers.push(srv.close);
    const c = imapClient("gmail", "box@send.example.com", { password: "app-pw", smtp_host: "127.0.0.1", smtp_port: srv.port });
    const raw = await mail();
    expect(await c.send(raw, { rfcMessageId: "<m1@send.example.com>" })).toEqual({ providerMessageId: null, providerThreadId: null, rfcMessageId: "<m1@send.example.com>" });
    expect(srv.sessions).toHaveLength(1);
    const s = srv.sessions[0]!;
    expect(s).toMatchObject({ auth: "box@send.example.com", from: "box@send.example.com", to: ["ann@smile.co.uk"] });
    expect(s.data).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
    expect(s.data).toContain("Message-ID: <m1@send.example.com>");
  });

  it("tells a wrong password, a refused address and a lost connection apart", async () => {
    const srv = await smtpServer({ password: "app-pw", refuse: "ann@smile.co.uk" });
    closers.push(srv.close);
    const wrong = imapClient("gmail", "box@send.example.com", { password: "nope", smtp_host: "127.0.0.1", smtp_port: srv.port });
    await expect(wrong.send(await mail(), { rfcMessageId: "<m1@send.example.com>" })).rejects.toBeInstanceOf(ReconnectError);
    const refused = imapClient("gmail", "box@send.example.com", { password: "app-pw", smtp_host: "127.0.0.1", smtp_port: srv.port });
    await expect(refused.send(await mail(), { rfcMessageId: "<m1@send.example.com>" })).rejects.toBeInstanceOf(RejectedError);
    expect(srv.sessions).toHaveLength(0);

    // Handed over, then the connection dropped: nobody knows whether it left (status 0, never resent by itself).
    const dropping = await smtpServer({ password: "app-pw", dropAfterData: true });
    closers.push(dropping.close);
    const lost = imapClient("gmail", "box@send.example.com", { password: "app-pw", smtp_host: "127.0.0.1", smtp_port: dropping.port });
    const e = await lost.send(await mail(), { rfcMessageId: "<m1@send.example.com>" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ProviderError);
    expect((e as ProviderError).status).toBe(0);

    // Nobody listening: refused before anything was handed over (freed to try again later).
    await dropping.close();
    closers.pop();
    const down = imapClient("gmail", "box@send.example.com", { password: "app-pw", smtp_host: "127.0.0.1", smtp_port: dropping.port });
    const d = await down.send(await mail(), { rfcMessageId: "<m1@send.example.com>" }).catch((x: unknown) => x);
    expect(d).toBeInstanceOf(ProviderError);
    expect((d as ProviderError).status).toBe(421);
  });
});

describe("connection rules", () => {
  it("uses TLS on 465 and 993, STARTTLS on 587, and plain text only to this computer", () => {
    expect(connectionOptions("gmail", "a@b.co", { password: "x" })).toMatchObject({
      smtp: { host: "smtp.gmail.com", port: 465, secure: true, requireTLS: false, ignoreTLS: false },
      imap: { host: "imap.gmail.com", port: 993, secure: true },
    });
    expect(connectionOptions("outlook", "a@b.co", { password: "x" })).toMatchObject({
      smtp: { host: "smtp.office365.com", port: 587, secure: false, requireTLS: true, ignoreTLS: false },
      imap: { host: "outlook.office365.com", port: 993, secure: true },
    });
    expect(connectionOptions("gmail", "a@b.co", { password: "x", smtp_host: "mail.example.com", smtp_port: 2525, imap_host: "mail.example.com", imap_port: 143 })).toMatchObject({
      smtp: { secure: false, requireTLS: true, ignoreTLS: false },
      imap: { secure: true },
    });
    expect(connectionOptions("gmail", "a@b.co", { password: "x", smtp_host: "127.0.0.1", smtp_port: 2525, imap_host: "127.0.0.1", imap_port: 1143 })).toMatchObject({
      smtp: { secure: false, requireTLS: false, ignoreTLS: true },
      imap: { secure: false },
    });
  });

  it("reads the envelope from the To and Cc headers, folded or not", () => {
    const raw = Buffer.from("From: A <a@x.co>\r\nTo: Ann <Ann@Smile.co.uk>,\r\n bob@smile.co.uk\r\nCc: cat@smile.co.uk\r\nSubject: To: not@this.one\r\n\r\nTo: nor@this.one\r\n");
    expect(envelopeRecipients(raw)).toEqual(["ann@smile.co.uk", "bob@smile.co.uk", "cat@smile.co.uk"]);
  });
});
