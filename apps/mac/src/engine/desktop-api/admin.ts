import { open, parseKey, seal } from "../../../../worker/src/secrets";
import { isOwnKeyProvider, last4, OWN_KEY_PROVIDERS, verifyAiKey } from "../../../../web/src/lib/ai-features";
import { normaliseDomain, normaliseLocalPart, resendDomains } from "../../../../web/src/lib/sending-domains";
import type { Answer, Caller, DesktopApiDeps } from "./types";

// Admin and account work the desktop window can't do itself
// (docs/stage4-conversion.md, "Engine endpoints"): anything that needs the
// team's encryption key (CONNECTIONS_KEY), a platform key opened from the
// database, an outside service (an AI provider, Resend) or the engine's own
// database privileges. The window never gets a service-role key: it posts
// the form's values here and gets back the same { ok } / { error } answer the
// server action gave.
//
// Every admin endpoint checks first that the caller is an Owner or Admin
// (platform_admin_role(), the same check as the web app's Admin area). The
// admin_* database functions then run as the caller, so the database checks
// the role again and writes the platform audit log under their name, exactly
// as when the web app's server called them with the person's session.

type Fields = Record<string, unknown>;
type DbError = { code?: string; message: string };

// Errors the database raises on purpose carry plain-language messages (the web app's READABLE sets).
const READABLE = new Set(["42501", "P0001", "P0002", "22023", "23505", "23514"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET_PROVIDERS = new Set([
  "anthropic", "openai", "google_ai", "dataforseo", "bettercontact", "reacher", "resend", "pagespeed", "serper", "brave_search", "companies_house", "spamhaus_dqs", "sam_gov", "hunter", "sec_user_agent", "abr_guid", "tomba", "snov", "pdl", "usajobs",
]);

const str = (b: Fields, key: string, max = 500) => String(b[key] ?? "").trim().slice(0, max);
const ok = (message: string, extra: Fields = {}): Answer => ({ status: 200, body: { ok: message, ...extra } });
const fail = (message: string, status = 400): Answer => ({ status, body: { error: message, message } });

export function readable(e: unknown, fallback = "That didn't work. Please try again."): string {
  const err = e as DbError | undefined;
  return err?.code && READABLE.has(err.code) ? err.message : fallback;
}

/** Calls a public database function as the caller, with named arguments. */
export async function callAs<T = unknown>(deps: DesktopApiDeps, caller: Caller, fn: string, args: Fields): Promise<T> {
  if (!/^[a-z_][a-z0-9_]*$/.test(fn)) throw new Error("bad function name");
  const names = Object.keys(args);
  for (const n of names) if (!/^[a-z_][a-z0-9_]*$/.test(n)) throw new Error("bad argument name");
  const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")}) as v`;
  const values = names.map((n) => {
    const v = args[n];
    // jsonb arguments (objects, lists of objects) go in as JSON text; lists of plain values are Postgres arrays (text[]).
    const plainList = Array.isArray(v) && v.every((x) => x === null || typeof x !== "object");
    return v !== null && typeof v === "object" && !plainList ? JSON.stringify(v) : v;
  });
  const r = await deps.pg.as("authenticated", caller.claims, (tx) => tx.query<{ v: T }>(sql, values));
  return r.rows[0]?.v as T;
}

/** Owner or Admin of the team (the web app's adminRole()); null otherwise. */
export async function adminRoleOf(deps: DesktopApiDeps, caller: Caller): Promise<"owner" | "admin" | null> {
  const role = await callAs<string | null>(deps, caller, "platform_admin_role", {}).catch(() => null);
  return role === "owner" || role === "admin" ? role : null;
}

function connectionsKey(deps: DesktopApiDeps): Buffer | null {
  const raw = deps.env().CONNECTIONS_KEY;
  try {
    return raw ? parseKey(raw) : null;
  } catch {
    return null;
  }
}

/** Seals a value with the team's key; null when this Mac has none (it always has one once the team exists). */
export function sealFor(deps: DesktopApiDeps, value: string, purpose?: string): string | null {
  const key = connectionsKey(deps);
  return key ? seal(value, key, purpose) : null;
}

async function run(deps: DesktopApiDeps, caller: Caller, fn: string, args: Fields, message: string): Promise<Answer> {
  try {
    await callAs(deps, caller, fn, args);
    return ok(message);
  } catch (e) {
    return fail(readable(e));
  }
}

/** The Resend API for sending domains: RESEND_API_KEY on this computer, else the active platform key (opened here, audited). */
async function resend(deps: DesktopApiDeps, caller: Caller) {
  const fromEnv = deps.env().RESEND_API_KEY?.trim();
  let key = fromEnv || null;
  if (!key) {
    const sealed = await callAs<string | null>(deps, caller, "admin_secret_ciphertext", { provider_in: "resend" }).catch(() => null);
    const k = connectionsKey(deps);
    key = sealed && k ? open(sealed, k) : null;
  }
  return key ? resendDomains(key, deps.fetch ?? fetch) : null;
}

/** Slots holding a phrase, not a token: the SEC contact is an app name and an email ("climbOS ops@example.com"). */
const PHRASE_SLOTS = new Set(["sec_user_agent"]);

const KEY_PROBLEM = (raw: string, provider = "") =>
  PHRASE_SLOTS.has(provider)
    ? /\S+@\S+\.\S+/.test(raw)
      ? null
      : "Add your app name and a contact email, e.g. climbOS ops@example.com."
    : raw.length < 8
      ? "That key looks too short. Paste the whole key."
      : /\s/.test(raw)
        ? "Keys don't contain spaces. Check what you pasted."
        : null;

/** POST /__climbos/admin/… and /__climbos/account/delete. Null when the path isn't one of these. */
export async function adminApi(method: string, path: string, body: unknown, caller: Caller, deps: DesktopApiDeps): Promise<Answer | null> {
  if (method !== "POST") return null;
  const b = (body ?? {}) as Fields;
  if (path === "/__climbos/account/delete") return deleteAccount(b, caller, deps);
  if (!path.startsWith("/__climbos/admin/")) return null;
  const action = path.slice("/__climbos/admin/".length);
  const KNOWN = ["secret", "secret/rotate", "seal", "credits", "ai-key", "ai-cap", "domain", "domain/check", "domain/remove", "seed-mailbox", "status"];
  if (!KNOWN.includes(action)) return null;

  const role = await adminRoleOf(deps, caller);
  if (!role) return fail("Only an Owner or Admin can do this.", 403);

  switch (action) {
    // Admin › API keys: a platform key, sealed here; the database stores ciphertext and the last four characters.
    case "secret": {
      const provider = str(b, "provider", 40);
      if (!SECRET_PROVIDERS.has(provider)) return fail("Choose a provider.");
      const label = str(b, "label", 80);
      if (!label) return fail("Give the key a label, such as Production.");
      const raw = str(b, "key", 1000);
      const problem = KEY_PROBLEM(raw, provider);
      if (problem) return fail(problem);
      const sealed = sealFor(deps, raw);
      if (!sealed) return fail("This Mac can't encrypt keys yet. Restart climbOS and try again.");
      return run(deps, caller, "admin_add_secret", { provider_in: provider, label_in: label, ciphertext_in: sealed, last4_in: raw.slice(-4) }, "Key saved.");
    }
    case "secret/rotate": {
      const id = str(b, "id", 60);
      if (!UUID.test(id)) return fail("Key not found.");
      const raw = str(b, "key", 1000);
      const problem = KEY_PROBLEM(raw, str(b, "provider", 40));
      if (problem) return fail(problem);
      const sealed = sealFor(deps, raw);
      if (!sealed) return fail("This Mac can't encrypt keys yet. Restart climbOS and try again.");
      return run(deps, caller, "admin_rotate_secret", { secret_id: id, ciphertext_in: sealed, last4_in: raw.slice(-4) }, "Key replaced.");
    }
    // Admin › Outreach and Outreach engine: a bridge token or a mailbox password, sealed here; the page saves the ciphertext with its own admin_* call.
    case "seal": {
      const value = String(b.value ?? "");
      if (!value || value.length > 4000) return fail("Nothing to save.");
      const sealed = sealFor(deps, value);
      return sealed ? { status: 200, body: { sealed } } : fail("This Mac can't encrypt secrets yet. Restart climbOS and try again.");
    }
    case "credits": {
      const ws = str(b, "ws", 60);
      if (!UUID.test(ws)) return fail("Workspace not found.");
      const raw = str(b, "amount", 12).replace(/[,\s]/g, "");
      if (!/^-?\d+$/.test(raw)) return fail("Enter a whole number. Use a minus sign to remove credits.");
      const amount = Number(raw);
      if (amount === 0 || Math.abs(amount) > 10_000_000) return fail("Enter a number between 1 and 10,000,000 (or the negative).");
      return run(
        deps,
        caller,
        "admin_adjust_credits",
        { ws, amount, note: str(b, "note", 300) || null, ref: null },
        amount > 0 ? `Granted ${amount.toLocaleString("en-GB")} credits.` : `Removed ${Math.abs(amount).toLocaleString("en-GB")} credits.`,
      );
    }
    // Admin › Workspaces › AI: the workspace's own AI key, checked with the provider, then sealed.
    case "ai-key": {
      const ws = str(b, "ws", 60);
      if (!UUID.test(ws)) return fail("Workspace not found.");
      const provider = str(b, "provider", 40);
      if (!isOwnKeyProvider(provider)) return fail("Choose a provider.");
      const key = String(b.key ?? "").trim();
      const problem = await verifyAiKey(provider, key, deps.fetch ?? fetch);
      if (problem) return fail(problem);
      const sealed = sealFor(deps, key);
      if (!sealed) return fail("This Mac can't encrypt keys yet. Restart climbOS and try again.");
      return run(
        deps,
        caller,
        "admin_save_ai_key",
        { ws, provider_in: provider, label: OWN_KEY_PROVIDERS[provider].label, secret: sealed, last4: last4(key) },
        "Key saved. This workspace's AI now runs on it and uses no credits.",
      );
    }
    case "ai-cap": {
      const ws = str(b, "ws", 60);
      if (!UUID.test(ws)) return fail("Workspace not found.");
      const raw = str(b, "cap", 10).replace(/[,\s]/g, "");
      const cap = raw === "" ? null : Number(raw);
      if (cap !== null && (!Number.isInteger(cap) || cap < 0 || cap > 100_000)) return fail("Use a whole number from 0 to 100,000, or leave it empty for the default.");
      return run(deps, caller, "admin_set_ai_daily_cap", { ws, cap }, cap === null ? "Daily limit reset to the default." : `Daily limit set to ${cap.toLocaleString("en-GB")} credits.`);
    }
    // Admin › Workspaces › Email: the workspace's own sending domain at Resend.
    case "domain": {
      const ws = str(b, "ws", 60);
      if (!UUID.test(ws)) return fail("Workspace not found.");
      const domain = normaliseDomain(str(b, "domain", 260));
      if (!domain) return fail("Enter a domain like yourbusiness.com.");
      if (/(^|\.)climbos\.app$/.test(domain)) return fail("Use the business's own domain.");
      const local = normaliseLocalPart(str(b, "from_local", 64) || "hello");
      if (!local) return fail("The address before the @ can use letters, numbers, dots, dashes and underscores.");
      let id: string;
      try {
        id = await callAs<string>(deps, caller, "admin_add_sending_domain", { ws, domain_in: domain, from_local_in: local });
      } catch (e) {
        return fail(readable(e, "We couldn't add that domain. Please try again."));
      }
      const api = await resend(deps, caller);
      if (!api) return ok(`Added ${domain}. Resend isn't set up on this Mac (see Platform status), so the DNS records shown are the usual outline.`);
      try {
        const d = await api.create(domain);
        await callAs(deps, caller, "admin_record_sending_domain", { domain_id: id, provider_id_in: d.id, status_in: d.status, records_in: d.records });
      } catch (e) {
        process.stderr.write(`[admin] sending domain create failed: ${e instanceof Error ? e.message : String(e)}\n`);
        return fail("Added here, but Resend didn't accept it. Check the domain, remove it and try again.");
      }
      return ok(`Added ${domain}. Send the DNS records below to the customer, then check again.`);
    }
    case "domain/check": {
      const id = str(b, "id", 60);
      if (!UUID.test(id)) return fail("Domain not found.");
      // The domain and its Resend id come from the database (the engine's own read), not the form.
      const row = (await deps.pg.db.query<{ domain: string; provider_id: string | null }>("select domain, provider_id from public.sending_domains where id = $1", [id])).rows[0];
      if (!row) return fail("Domain not found.");
      const api = await resend(deps, caller);
      if (!api) return fail("Resend isn't set up on this Mac. See Platform status.");
      try {
        const providerId = row.provider_id || (await api.create(row.domain)).id;
        if (row.provider_id) await api.verify(providerId);
        const fresh = await api.get(providerId);
        await callAs(deps, caller, "admin_record_sending_domain", { domain_id: id, provider_id_in: providerId, status_in: fresh.status, records_in: fresh.records });
        return fresh.status === "verified"
          ? ok(`${row.domain} is verified. The workspace's journeys now send from it.`)
          : ok("Not verified yet. DNS changes can take a few hours; check again later.");
      } catch (e) {
        if ((e as DbError)?.code) return fail(readable(e));
        process.stderr.write(`[admin] sending domain check failed: ${e instanceof Error ? e.message : String(e)}\n`);
        return fail("We couldn't check with Resend. Try again in a minute.");
      }
    }
    case "domain/remove": {
      const id = str(b, "id", 60);
      if (!UUID.test(id)) return fail("Domain not found.");
      let row: { domain: string; provider_id: string | null } | undefined;
      try {
        // A set-returning function: its rows come back as one composite per call here, so read them as a table.
        const r = await deps.pg.as("authenticated", caller.claims, (tx) =>
          tx.query<{ domain: string; provider_id: string | null }>("select domain, provider_id from public.admin_remove_sending_domain(domain_id => $1)", [id]),
        );
        row = r.rows[0];
      } catch (e) {
        return fail(readable(e));
      }
      if (row?.provider_id) {
        const api = await resend(deps, caller).catch(() => null);
        if (api) await api.remove(row.provider_id).catch((e: unknown) => process.stderr.write(`[admin] sending domain remove failed: ${e instanceof Error ? e.message : String(e)}\n`));
      }
      return ok(`Removed ${row?.domain ?? "the domain"}. Journeys send from the shared climbOS domain again.`);
    }
    // Admin › Outreach engine: a Yahoo (or other IMAP) seed mailbox with an app password.
    case "seed-mailbox": {
      const address = str(b, "address", 320).toLowerCase();
      const password = str(b, "password", 200);
      const purposes = (Array.isArray(b.purposes) ? b.purposes : []).map(String).filter((p) => p === "warmup" || p === "placement" || p === "dmarc");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return fail("Enter the mailbox's address.");
      if (password.length < 8) return fail("Enter the mailbox's app password.");
      if (!purposes.length) return fail("Pick what the mailbox is for.");
      const sealed = sealFor(deps, JSON.stringify({ password }));
      if (!sealed) return fail("This Mac can't encrypt secrets yet. Restart climbOS and try again.");
      return run(deps, caller, "admin_save_seed_mailbox", { provider_in: "yahoo", address_in: address, purposes_in: purposes, auth_in: "imap", secret_in: sealed, scopes_in: [] }, `Added ${address}.`);
    }
    // Admin › Platform status: which settings this Mac has, by name only (never a value).
    case "status": {
      const env = deps.env();
      const names = Array.isArray(b.names) ? b.names.map(String).filter((n) => /^[A-Z][A-Z0-9_]{1,63}$/.test(n)).slice(0, 200) : [];
      const set = names.filter((n) => Boolean(env[n]?.trim()));
      // Always there in the Mac app: the background worker (the engine's job queue) and the database (its local stand-in for Supabase).
      const always = ["WORKER_ENABLED", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"].filter((n) => names.includes(n) || n === "WORKER_ENABLED");
      return { status: 200, body: { set: [...new Set([...set, ...always])] } };
    }
  }
  return null;
}

/**
 * Settings › Sign-in & security › Delete my account, in the Mac app. The
 * team's Owner can't leave while others are on the team (the database says
 * so); otherwise the engine removes the person's photos and their local
 * sign-in record (their profile, memberships and settings go with it; rows
 * they created stay without their name), then signs this Mac out.
 */
async function deleteAccount(b: Fields, caller: Caller, deps: DesktopApiDeps): Promise<Answer> {
  const id = caller.claims.sub ?? "";
  if (!UUID.test(id)) return fail("Sign in first.", 401);
  if (str(b, "confirm", 40).toLowerCase() !== "delete my account") return fail('Type "delete my account" to confirm.');
  let blockers: unknown[];
  try {
    const r = await deps.pg.as("authenticated", caller.claims, (tx) => tx.query("select * from public.account_deletion_blockers()"));
    blockers = r.rows;
  } catch {
    return fail("We couldn't check your workspaces. Try again.");
  }
  if (blockers.length) return fail("You're the team's Owner. Hand ownership to someone else in Settings › Team first.");
  try {
    const photos = await deps.listFiles("avatars", id);
    if (photos.length) deps.removeFiles("avatars", photos.map((f) => `${id}/${f.name}`));
    await deps.pg.db.query("delete from auth.users where id = $1", [id]);
  } catch (e) {
    process.stderr.write(`[account] delete failed: ${e instanceof Error ? e.message : String(e)}\n`);
    return fail("We couldn't delete your account. Try again.");
  }
  setTimeout(() => deps.signOut(), 50);
  return ok("Your account was deleted.");
}
