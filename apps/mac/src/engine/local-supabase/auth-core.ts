import { exportJWK, generateKeyPair, importJWK, jwtVerify, SignJWT, type JWK } from "jose";
import { randomBytes, toBase64Url } from "../sync/team-core";
import type { Claims, LocalPg } from "./pg-core";

// A local stand-in for Supabase Auth: signs ES256 access tokens that
// supabase-js verifies against our JWKS (as `auth.getClaims()` does on
// Supabase), refreshes sessions, and answers /user. People sign in once on
// this computer; there's no password or OAuth flow locally.
// No Node APIs (jose runs on Web Crypto), so the background window uses it
// too; auth.ts adds the Node engine's key file.

/** Where the signing key is kept (a file in the data folder). */
export type KeyStore = { read(): Promise<string | null>; write(json: string): Promise<void> };

const ACCESS_TTL_S = 3600;

type Key = Awaited<ReturnType<typeof importJWK>>;

export type LocalUser = { id: string; email: string; name: string };

export type Session = {
  access_token: string;
  token_type: "bearer";
  expires_in: number;
  expires_at: number;
  refresh_token: string;
  user: Record<string, unknown>;
};

export class LocalAuthCore {
  protected constructor(
    private readonly pg: LocalPg,
    private readonly issuer: string,
    private readonly privateKey: Key,
    private readonly publicKey: Key,
    private readonly publicJwk: JWK,
  ) {}

  /** Loads the signing key from `keys`, creating it on first run. */
  static async openWith(pg: LocalPg, keys: KeyStore, issuer: string): Promise<LocalAuthCore> {
    let priv: JWK;
    const saved = await keys.read();
    if (saved) priv = JSON.parse(saved) as JWK;
    else {
      const { privateKey } = await generateKeyPair("ES256", { extractable: true });
      priv = { ...(await exportJWK(privateKey)), kid: globalThis.crypto.randomUUID(), alg: "ES256", use: "sig" };
      await keys.write(JSON.stringify(priv));
    }
    const { d: _d, ...pub } = priv;
    await pg.db.exec(`
      create table if not exists climbos_local.refresh_tokens (
        token text primary key, user_id uuid not null, created_at timestamptz not null default now(), revoked boolean not null default false
      );
    `);
    return new LocalAuthCore(pg, issuer, await importJWK(priv, "ES256"), await importJWK(pub, "ES256"), pub);
  }

  jwks() {
    return { keys: [this.publicJwk] };
  }

  /** Finds or creates the auth user for this email. */
  async ensureUser(email: string, name: string): Promise<LocalUser> {
    const found = await this.pg.db.query<{ id: string }>("select id from auth.users where lower(email) = lower($1)", [email]);
    if (found.rows[0]) return { id: found.rows[0].id, email, name };
    const r = await this.pg.db.query<{ id: string }>("insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id", [
      email,
      JSON.stringify({ full_name: name, name }),
    ]);
    return { id: r.rows[0]!.id, email, name };
  }

  async userRecord(id: string): Promise<Record<string, unknown> | null> {
    const r = await this.pg.db.query<{ id: string; email: string; meta: Record<string, unknown>; confirmed: string | null }>(
      "select id, email, raw_user_meta_data as meta, email_confirmed_at::text as confirmed from auth.users where id = $1",
      [id],
    );
    const u = r.rows[0];
    if (!u) return null;
    return {
      id: u.id,
      aud: "authenticated",
      role: "authenticated",
      email: u.email,
      email_confirmed_at: u.confirmed,
      app_metadata: { provider: "local", providers: ["local"] },
      user_metadata: u.meta,
      identities: [],
      is_anonymous: false,
      created_at: u.confirmed,
      updated_at: u.confirmed,
    };
  }

  async createSession(userId: string): Promise<Session> {
    const user = await this.userRecord(userId);
    if (!user) throw new Error("No such user");
    const now = Math.floor(Date.now() / 1000);
    const sessionId = globalThis.crypto.randomUUID();
    const access = await new SignJWT({
      email: user.email,
      role: "authenticated",
      aal: "aal1",
      session_id: sessionId,
      is_anonymous: false,
      user_metadata: user.user_metadata,
      app_metadata: user.app_metadata,
    })
      .setProtectedHeader({ alg: "ES256", kid: this.publicJwk.kid!, typ: "JWT" })
      .setSubject(userId)
      .setIssuer(this.issuer)
      .setAudience("authenticated")
      .setIssuedAt(now)
      .setExpirationTime(now + ACCESS_TTL_S)
      .sign(this.privateKey);
    const refresh = toBase64Url(randomBytes(24));
    await this.pg.db.query("insert into climbos_local.refresh_tokens (token, user_id) values ($1, $2)", [refresh, userId]);
    return { access_token: access, token_type: "bearer", expires_in: ACCESS_TTL_S, expires_at: now + ACCESS_TTL_S, refresh_token: refresh, user };
  }

  async refresh(token: string): Promise<Session | null> {
    const r = await this.pg.db.query<{ user_id: string }>("update climbos_local.refresh_tokens set revoked = true where token = $1 and not revoked returning user_id", [token]);
    const userId = r.rows[0]?.user_id;
    return userId ? this.createSession(userId) : null;
  }

  async signOut(userId: string): Promise<void> {
    await this.pg.db.query("update climbos_local.refresh_tokens set revoked = true where user_id = $1", [userId]);
  }

  /** Verifies a Bearer token; returns its claims, or null. */
  async verify(token: string): Promise<Claims | null> {
    try {
      const { payload } = await jwtVerify(token, this.publicKey, {
        issuer: this.issuer,
        audience: "authenticated",
      });
      return payload as Claims;
    } catch {
      return null;
    }
  }
}

/** The cookie @supabase/ssr reads, for a session on `baseUrl` (its name comes from the host). */
export function sessionCookie(baseUrl: string, session: Session): { name: string; value: string } {
  const ref = new URL(baseUrl).hostname.split(".")[0];
  return { name: `sb-${ref}-auth-token`, value: `base64-${toBase64Url(new TextEncoder().encode(JSON.stringify(session)))}` };
}
