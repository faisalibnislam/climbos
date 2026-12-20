// Stand-ins for Reacher and MillionVerifier. The name in front of the @ decides the answer, so no real mail server is asked.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const base = {
  is_reachable: "safe", misc: { is_disposable: false, is_role_account: false }, mx: { accepts_mail: true, records: ["mx1.example.com."] },
  smtp: { can_connect_smtp: true, has_full_inbox: false, is_catch_all: false, is_deliverable: true, is_disabled: false }, syntax: { is_valid_syntax: true },
};
export const reacherSays = (email: string) => {
  const name = email.split("@")[0]!.toLowerCase(), has = (w: string) => name.includes(w), smtp = (x: object) => ({ ...base.smtp, is_deliverable: false, ...x });
  if (has("gone")) return { ...base, is_reachable: "invalid", smtp: smtp({}) };
  if (has("off")) return { ...base, is_reachable: "invalid", smtp: smtp({ is_disabled: true }) };
  if (has("nomx")) return { ...base, is_reachable: "invalid", mx: { accepts_mail: false, records: [] }, smtp: { type: "SmtpError", message: "x" } };
  if (has("full")) return { ...base, is_reachable: "risky", smtp: smtp({ has_full_inbox: true }) };
  if (has("catchall")) return { ...base, is_reachable: "risky", smtp: smtp({ is_catch_all: true, is_deliverable: true }) };
  if (has("blocked")) return { ...base, is_reachable: "unknown", smtp: smtp({ can_connect_smtp: false }) };
  if (has("unsure")) return { ...base, is_reachable: "unknown", smtp: { type: "SmtpError", message: "greylisted" } };
  return base;
};
export async function fakeMail(o: { wait?: number; port?: number } = {}) {
  const seen = { reacher: [] as { email: string; secret?: string; at: number }[], paid: [] as string[] }, state = { down: false, paidError: "" };
  const s = createServer((req, res) => {
    const url = new URL(req.url!, "http://x"), say = (v: unknown, status = 200) => void setTimeout(() => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v)), o.wait ?? 0);
    if (url.pathname === "/api/v3/") {
      const email = url.searchParams.get("email")!, name = email.split("@")[0]!;
      seen.paid.push(email);
      if (state.paidError) return say({ error: state.paidError });
      return say({ email, result: name.includes("real") ? "ok" : name.includes("fake") ? "invalid" : name.includes("catchall") ? "catch_all" : "unknown", error: "" });
    }
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      if (state.down) return say({}, 503);
      const { to_email: email } = JSON.parse(body) as { to_email: string };
      seen.reacher.push({ email, secret: req.headers["x-reacher-secret"] as string | undefined, at: Date.now() });
      say(reacherSays(email));
    });
  });
  await new Promise<void>((done) => s.listen(o.port ?? 0, "127.0.0.1", done));
  return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen, state, close: () => new Promise((done) => s.close(done)) };
}
