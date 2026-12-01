import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Person, Role, TeamBundle } from "./convex";

// A stand-in for the climbOS sign-in service (apps/auth/convex/http.ts) for
// tests: the same routes, answers and rules, kept in memory. Not part of the
// app; only tests import it.

type Row = { email: string; role: Role; status: "invited" | "active" | "removed"; name: string | null };

export type FakeConvex = {
  url: string;
  /** Which Google account the next browser sign-in comes back as (null: Google reports an error). */
  nextGoogle: { email: string; name?: string } | { error: string } | null;
  /** Overrides the state the browser comes back with (to test a mismatch). */
  forceState: string | null;
  people: Map<string, Row>;
  team: TeamBundle | null;
  /** Session token → email; revoked tokens are deleted. */
  sessions: Map<string, string>;
  calls: { method: string; path: string; body: unknown; auth: string | null }[];
  /** What /google/start was asked for, last time. */
  lastStart: URLSearchParams | null;
  close(): Promise<void>;
};

const b64sha = (s: string) => createHash("sha256").update(s).digest("base64url");

export async function startFakeConvex(owner = "owner@example.com"): Promise<FakeConvex> {
  const tickets = new Map<string, { challenge: string; email: string; name: string | null; used: boolean }>();
  let server: Server;
  const fake: FakeConvex = {
    url: "",
    nextGoogle: null,
    forceState: null,
    people: new Map(),
    team: null,
    sessions: new Map(),
    calls: [],
    lastStart: null,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };

  const json = (res: ServerResponse, status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const who = (req: IncomingMessage) => {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const email = token ? fake.sessions.get(token) : undefined;
    const p = email ? fake.people.get(email) : undefined;
    return p && p.status === "active" ? p : null;
  };

  server = createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", fake.url);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, string>) : {};
    fake.calls.push({ method: req.method ?? "GET", path: u.pathname, body, auth: req.headers.authorization ?? null });

    if (u.pathname === "/google/start") {
      fake.lastStart = u.searchParams;
      const port = Number(u.searchParams.get("port"));
      const state = u.searchParams.get("state") ?? "";
      const challenge = u.searchParams.get("challenge") ?? "";
      if (!Number.isInteger(port) || port < 1024 || !/^[\w-]{16,128}$/.test(state) || !/^[\w-]{43}$/.test(challenge)) return json(res, 400, { error: "bad start" });
      const back = new URL(`http://127.0.0.1:${port}/climbos/google`);
      const g = fake.nextGoogle;
      const params: Record<string, string> = { state: fake.forceState ?? state };
      if (!g || "error" in g) params.error = g && "error" in g ? g.error : "google";
      else {
        const ticket = randomBytes(16).toString("base64url");
        tickets.set(ticket, { challenge, email: g.email.toLowerCase(), name: g.name ?? null, used: false });
        params.ticket = ticket;
      }
      back.search = new URLSearchParams(params).toString();
      return res.writeHead(302, { location: back.toString() }).end();
    }
    if (u.pathname === "/session/redeem" && req.method === "POST") {
      const t = tickets.get(body.ticket ?? "");
      if (!t || t.used || t.challenge !== b64sha(body.verifier ?? "")) return json(res, 400, { status: "expired" });
      t.used = true;
      let p = fake.people.get(t.email);
      if (!p && t.email === owner) fake.people.set(t.email, (p = { email: t.email, role: "owner", status: "invited", name: null }));
      if (!p || p.status === "removed") return json(res, 403, { status: "not_invited", email: t.email });
      p.status = "active";
      if (t.name) p.name = t.name;
      const session = randomBytes(16).toString("base64url");
      fake.sessions.set(session, t.email);
      return json(res, 200, { status: "ok", session, email: t.email, name: p.name, role: p.role, team: fake.team });
    }
    if (u.pathname === "/session/check") {
      const p = who(req);
      return p ? json(res, 200, { status: "ok", email: p.email, role: p.role, name: p.name }) : json(res, 401, { status: "signed_out" });
    }
    if (u.pathname === "/session/signout") {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      if (token) fake.sessions.delete(token);
      return json(res, 200, { ok: true });
    }
    const actor = who(req);
    if (!actor) return json(res, 401, { error: "Sign in first." });
    const manage = actor.role === "owner" || actor.role === "admin";
    if (u.pathname === "/people") {
      const order = { owner: 0, admin: 1, member: 2 };
      const people: Person[] = [...fake.people.values()]
        .filter((p) => p.status !== "removed")
        .sort((a, b) => order[a.role] - order[b.role] || a.email.localeCompare(b.email))
        .map((p) => ({ email: p.email, role: p.role, status: p.status as "invited" | "active", name: p.name, invitedAt: 1, joinedAt: p.status === "active" ? 2 : null }));
      return json(res, 200, { people });
    }
    const email = (body.email ?? "").trim().toLowerCase();
    if (u.pathname === "/people/invite") {
      if (!manage) return json(res, 400, { error: "Only an Owner or Admin can invite people." });
      const p = fake.people.get(email);
      if (p && p.status !== "removed") return json(res, 400, { error: `${email} is already on the team.` });
      fake.people.set(email, { email, role: body.role as Role, status: "invited", name: null });
      return json(res, 200, { ok: true });
    }
    if (u.pathname === "/people/role") {
      if (!manage) return json(res, 400, { error: "Only an Owner or Admin can change roles." });
      const p = fake.people.get(email);
      if (!p || p.status === "removed") return json(res, 400, { error: `${email} isn't on the team.` });
      if (p.role === "owner") return json(res, 400, { error: "The Owner's role can't be changed here." });
      p.role = body.role as Role;
      return json(res, 200, { ok: true });
    }
    if (u.pathname === "/people/remove") {
      if (!manage) return json(res, 400, { error: "Only an Owner or Admin can remove people." });
      const p = fake.people.get(email);
      if (!p || p.status === "removed") return json(res, 400, { error: `${email} isn't on the team.` });
      if (p.role === "owner") return json(res, 400, { error: "The Owner can't be removed." });
      p.status = "removed";
      for (const [token, e] of fake.sessions) if (e === email) fake.sessions.delete(token);
      return json(res, 200, { ok: true });
    }
    if (u.pathname === "/team") {
      if (actor.role !== "owner") return json(res, 400, { error: "Only the Owner sets up the team." });
      if (fake.team && fake.team.teamId !== body.teamId) return json(res, 400, { error: "A different team is already set up." });
      fake.team = body as unknown as TeamBundle;
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}

/**
 * A browser for tests: follows the service's redirect to the Mac's loopback
 * address, like a real browser after Google; `page` resolves with what the
 * loopback server answered.
 */
export function fakeBrowser() {
  let resolvePage!: (p: { status: number; html: string }) => void;
  const page = new Promise<{ status: number; html: string }>((r) => (resolvePage = r));
  const open = async (url: string) => {
    const start = await fetch(url, { redirect: "manual" });
    const loc = start.headers.get("location");
    if (!loc) throw new Error(`no redirect from ${url}: ${start.status}`);
    void fetch(loc).then(async (r) => resolvePage({ status: r.status, html: await r.text() }));
  };
  return { open, page };
}
