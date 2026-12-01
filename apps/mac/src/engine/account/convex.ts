// The climbOS sign-in service (apps/auth, a Convex app): Google sign-in, the
// team's invite list and its join bundle. apps/auth/README.md is the contract.
// The session token is a bearer secret: it is sent only to the service and
// never logged.

declare const __CLIMBOS_AUTH_URL__: string;

/** The Convex site URL baked into this build (scripts/auth-config.mjs); CLIMBOS_AUTH_URL overrides it (development, tests). */
export function defaultAuthUrl(): string {
  const baked = typeof __CLIMBOS_AUTH_URL__ === "string" ? __CLIMBOS_AUTH_URL__ : "";
  return (process.env.CLIMBOS_AUTH_URL?.trim() || baked || "https://hallowed-walrus-849.convex.site").replace(/\/+$/, "");
}

export type Role = "owner" | "admin" | "member";

/** The team's join bundle, as the Owner's Mac uploads it (POST /team). */
export type TeamBundle = { teamId: string; teamKey: string; connectionsKey: string; unsubscribeSecret: string; relayUrl?: string };

export type Redeemed =
  | { status: "ok"; session: string; email: string; name: string | null; role: Role; team: TeamBundle | null }
  | { status: "not_invited"; email: string }
  | { status: "expired" };

export type Checked = { status: "ok"; email: string; role: Role; name: string | null } | { status: "signed_out" };

export type Person = { email: string; role: Role; status: "invited" | "active"; name: string | null; invitedAt: number; joinedAt: number | null };

/** The service couldn't be reached or didn't answer in time (as opposed to answering "no"). */
export class OfflineError extends Error {
  constructor(message = "climbOS's sign-in service can't be reached. Check your internet connection.") {
    super(message);
    this.name = "OfflineError";
  }
}

/** The service answered with an error; `message` is its own words when it gave some. */
export class ServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ServiceError";
  }
}

type FetchLike = typeof fetch;

export class AuthService {
  constructor(
    readonly baseUrl: string,
    private readonly fetcher: FetchLike = fetch,
  ) {}

  private async call(method: "GET" | "POST", path: string, opts: { token?: string; body?: unknown; timeoutMs?: number } = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    let res: Response;
    try {
      res = await this.fetcher(`${this.baseUrl}${path}`, {
        method,
        headers: { ...(opts.body !== undefined ? { "content-type": "application/json" } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      });
    } catch {
      throw new OfflineError();
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status >= 500) throw new ServiceError(res.status, typeof body.error === "string" ? body.error : "climbOS's sign-in service ran into a problem. Try again in a minute.");
    return { status: res.status, body };
  }

  /** Exchanges a sign-in ticket and its PKCE verifier for a session (POST /session/redeem). */
  async redeem(args: { ticket: string; verifier: string; deviceId: string; deviceName: string }): Promise<Redeemed> {
    const r = await this.call("POST", "/session/redeem", { body: args });
    if (r.body.status === "ok" && typeof r.body.session === "string") return r.body as unknown as Redeemed;
    if (r.body.status === "not_invited") return { status: "not_invited", email: String(r.body.email ?? "") };
    if (r.body.status === "expired") return { status: "expired" };
    throw new ServiceError(r.status, typeof r.body.error === "string" ? r.body.error : "Sign-in didn't work. Try again.");
  }

  /** Whether the session is still good (POST /session/check). 5 s by default: launch mustn't wait long when offline. */
  async check(token: string, timeoutMs = 5000): Promise<Checked> {
    const r = await this.call("POST", "/session/check", { token, timeoutMs });
    if (r.status === 401) return { status: "signed_out" };
    if (r.status !== 200) throw new ServiceError(r.status, "climbOS couldn't check your sign-in.");
    return { status: "ok", email: String(r.body.email), role: r.body.role as Role, name: (r.body.name as string | null) ?? null };
  }

  async signOut(token: string): Promise<void> {
    await this.call("POST", "/session/signout", { token, timeoutMs: 5000 });
  }

  /** The team list (GET /people). */
  async people(token: string): Promise<Person[]> {
    const r = await this.call("GET", "/people", { token });
    this.ensureOk(r);
    return (r.body.people as Person[]) ?? [];
  }

  async invite(token: string, email: string, role: "admin" | "member"): Promise<void> {
    this.ensureOk(await this.call("POST", "/people/invite", { token, body: { email, role } }));
  }

  async setRole(token: string, email: string, role: "admin" | "member"): Promise<void> {
    this.ensureOk(await this.call("POST", "/people/role", { token, body: { email, role } }));
  }

  async remove(token: string, email: string): Promise<void> {
    this.ensureOk(await this.call("POST", "/people/remove", { token, body: { email } }));
  }

  /** The Owner's Mac stores the team's join bundle (POST /team). */
  async putTeam(token: string, bundle: TeamBundle): Promise<void> {
    this.ensureOk(await this.call("POST", "/team", { token, body: bundle }));
  }

  private ensureOk(r: { status: number; body: Record<string, unknown> }) {
    if (r.status === 200) return;
    throw new ServiceError(r.status, typeof r.body.error === "string" ? r.body.error : "That didn't work. Try again.");
  }
}

/** True for the service's "signed out, revoked or removed" answer. */
export const isSignedOut = (e: unknown) => e instanceof ServiceError && e.status === 401;
