// A stand-in for Resend, the mail service behind campaigns. Nothing leaves this computer. Run on its own: CAMPAIGN_WEBHOOK_SECRET=… node --import tsx test/letters.ts http://127.0.0.1:3213
// GET /sent lists what it was given. An address with "bounce" in it bounces, one with "spam" complains.
import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";

type Json = Record<string, any>;
const back = process.argv[2] ?? "http://127.0.0.1:3213", secret = Buffer.from((process.env.CAMPAIGN_WEBHOOK_SECRET ?? "").replace(/^whsec_/, ""), "base64"), domains = new Map<string, Json>(), seen = new Map<string, string>(), sent: Json[] = [];
async function tell(type: string, mail: Json, more: Json = {}) {
  const id = `msg_${randomUUID()}`, at = Math.floor(Date.now() / 1000), body = JSON.stringify({ type, created_at: new Date().toISOString(), data: { email_id: mail.id, tags: mail.tags, ...more } });
  await fetch(`${back}/in/resend`, { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(at), "svix-signature": `v1,${createHmac("sha256", secret).update(`${id}.${at}.${body}`).digest("base64")}` } }).catch(() => undefined);
}
const records = (name: string, status: string) => [{ type: "TXT", name: `resend._domainkey.${name}`, value: "p=made-up-for-tests", status }, { type: "MX", name: `send.${name}`, value: "feedback-smtp.example.test", priority: 10, status }, { type: "TXT", name: `send.${name}`, value: "v=spf1 include:example.test ~all", status }];
createServer(async (req, res) => {
  let text = ""; for await (const c of req) text += String(c);
  const body = (text ? JSON.parse(text) : {}) as Json, path = req.url ?? "", say = (x: unknown, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(x)); }, id = path.split("/")[2] ?? "", d = domains.get(id);
  if (path === "/sent") return say(sent);
  if (path === "/domains" && req.method === "POST") { const made = { id: randomUUID(), name: body.name, status: "pending", records: records(body.name, "pending") }; domains.set(made.id, made); return say(made, 201); }
  if (path.startsWith("/domains/")) {
    if (!d) return say({ name: "not_found" }, 404);
    if (path.endsWith("/verify")) Object.assign(d, { status: "verified", records: records(d.name, "verified") });
    if (req.method === "DELETE") domains.delete(id);
    return say(d);
  }
  if (path === "/emails" && req.method === "POST") {
    const key = String(req.headers["idempotency-key"] ?? randomUUID()), old = seen.get(key); if (old) return say({ id: old });
    const mail = { ...body, id: randomUUID() } as Json; seen.set(key, mail.id); sent.push(mail); say({ id: mail.id });
    setTimeout(() => void (String(mail.to).includes("bounce") ? tell("email.bounced", mail, { bounce: { type: "Permanent" } }) : tell("email.delivered", mail).then(() => (String(mail.to).includes("spam") ? tell("email.complained", mail) : undefined))), 800); return;
  }
  say({ name: "not_found" }, 404);
}).listen(4174, "127.0.0.1", () => console.log("The made-up mail service answers on http://127.0.0.1:4174"));
