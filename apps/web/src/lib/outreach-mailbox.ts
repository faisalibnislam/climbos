import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { presenceEnv } from "@/lib/deployment-env";

// One-click "Connect Gmail" / "Connect Outlook" for outreach from the
// customer's own mailboxes (as many as they like per workspace). Each option
// only shows when its OAuth client is configured on the server; customers
// never see client ids, secrets or tokens.
//
// Scopes, and why (checked 2026-11-30). The narrowest set that covers
// sending, reading replies for the Unibox, threading, bounce reports and
// warm-up (marking warm-up mail important, moving it out of spam):
// - Gmail: gmail.modify only. It allows users.messages.send, reading messages
//   and history (replies, bounce reports), and changing labels (INBOX, SPAM,
//   IMPORTANT, UNREAD), but never deleting mail for good. gmail.send alone
//   can't read replies; gmail.metadata can't read bodies or use history with
//   message bodies; gmail.readonly can't move mail out of spam. gmail.modify
//   is a Google "restricted" scope: it works for test users now, and needs
//   Google's restricted-scope verification plus a yearly CASA security
//   assessment before the app can leave testing. See docs/outreach.md.
//   https://developers.google.com/workspace/gmail/api/auth/scopes
// - Outlook: Mail.ReadWrite (read replies, move warm-up mail out of Junk, mark
//   read and flagged), Mail.Send, and offline_access for a refresh token.
//   Delegated, no admin consent needed in most tenants.
//   https://learn.microsoft.com/en-us/graph/permissions-reference
//   https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow
// Mailboxes connected before 2026-11-30 (gmail.send + gmail.metadata,
// Mail.Send + Mail.ReadBasic) keep sending; the Unibox asks them to sign in again.

export type MailboxProvider = "gmail" | "outlook";

export const GMAIL_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/calendar.readonly"];
/** Must match apps/worker/src/outreach/providers.ts. */
export const OUTLOOK_SCOPES = ["openid", "email", "offline_access", "https://graph.microsoft.com/Mail.ReadWrite", "https://graph.microsoft.com/Mail.Send", "https://graph.microsoft.com/Calendars.Read"];

const REQUIRED: Record<MailboxProvider, string[]> = {
  gmail: ["https://www.googleapis.com/auth/gmail.modify"],
  outlook: ["mail.send", "mail.readwrite"],
};

function client(provider: MailboxProvider): { id: string; secret: string } | null {
  // Presence only in the desktop window (lib/deployment-env.ts); the real values on the server.
  const env = presenceEnv();
  const id = (provider === "gmail" ? env.GOOGLE_CLIENT_ID : env.MICROSOFT_CLIENT_ID)?.trim();
  const secret = (provider === "gmail" ? env.GOOGLE_CLIENT_SECRET : env.MICROSOFT_CLIENT_SECRET)?.trim();
  return id && secret ? { id, secret } : null;
}

/** Which one-click mailbox options this server can offer. */
export function mailboxOptions(): Record<MailboxProvider, boolean> {
  const key = Boolean(presenceEnv().CONNECTIONS_KEY);
  return { gmail: key && client("gmail") !== null, outlook: key && client("outlook") !== null };
}

export const isMailboxProvider = (v: string): v is MailboxProvider => v === "gmail" || v === "outlook";

export function newPkce(): { state: string; verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { state: randomBytes(16).toString("base64url"), verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function authorizeUrl(provider: MailboxProvider, redirectUri: string, state: string, challenge: string): string {
  const c = client(provider);
  if (!c) throw new Error("not configured");
  const u =
    provider === "gmail"
      ? new URL("https://accounts.google.com/o/oauth2/v2/auth")
      : new URL("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
  u.searchParams.set("client_id", c.id);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", (provider === "gmail" ? GMAIL_SCOPES : OUTLOOK_SCOPES).join(" "));
  u.searchParams.set("state", state);
  u.searchParams.set("code_challenge", challenge);
  u.searchParams.set("code_challenge_method", "S256");
  if (provider === "gmail") {
    u.searchParams.set("access_type", "offline");
    // Always ask, so Google hands over a refresh token even on a second connect.
    u.searchParams.set("prompt", "consent");
  } else {
    u.searchParams.set("response_mode", "query");
    u.searchParams.set("prompt", "select_account");
  }
  return u.toString();
}

type TokenResponse = { access_token?: string; refresh_token?: string; scope?: string; id_token?: string; error?: string };

export type MailboxGrant = { address: string; refreshToken: string; scopes: string[] };

export class MailboxConnectError extends Error {
  constructor(readonly code: "no-refresh" | "permission" | "no-address" | "failed") {
    super(code);
  }
}

/** Exchanges the code; checks the grant has both permissions and an address. */
export async function exchangeMailboxCode(provider: MailboxProvider, code: string, redirectUri: string, verifier: string): Promise<MailboxGrant> {
  const c = client(provider);
  if (!c) throw new MailboxConnectError("failed");
  const url = provider === "gmail" ? "https://oauth2.googleapis.com/token" : "https://login.microsoftonline.com/common/oauth2/v2.0/token";
  const body: Record<string, string> = {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: c.id,
    client_secret: c.secret,
    code_verifier: verifier,
  };
  if (provider === "outlook") body.scope = OUTLOOK_SCOPES.join(" ");
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(15_000),
  });
  const t = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || !t.access_token) throw new MailboxConnectError("failed");
  if (!t.refresh_token) throw new MailboxConnectError("no-refresh");
  const granted = (t.scope ?? "").split(/[\s+]+/).map((s) => decodeURIComponent(s));
  const lower = granted.map((s) => s.toLowerCase().replace("https://graph.microsoft.com/", ""));
  // Google lets people untick a permission on the consent screen: both are needed.
  if (!REQUIRED[provider].every((s) => lower.includes(s.toLowerCase()))) throw new MailboxConnectError("permission");
  const address = addressFromIdToken(t.id_token);
  if (!address) throw new MailboxConnectError("no-address");
  return { address, refreshToken: t.refresh_token, scopes: granted.filter(Boolean) };
}

/** The signed-in address from the ID token (email, or Microsoft's preferred_username). Display only; the token itself came straight from the provider. */
function addressFromIdToken(idToken?: string): string | null {
  if (!idToken) return null;
  try {
    const claims = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8")) as { email?: string; preferred_username?: string };
    const v = (claims.email ?? claims.preferred_username ?? "").trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
  } catch {
    return null;
  }
}
