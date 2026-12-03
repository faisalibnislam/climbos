// Migration 20261129320000_security_hardening.sql: connections, durable
// unsubscribes, consent evidence, the public form, approved media, journey
// senders, ad pauses, deleting people and workspaces, API keys, admin limits,
// free plans, refunds, erasure, retention, cold outreach and ad categories.
import { beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let outsider: string;
let ws: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const svc: Who = { role: "service_role" };
const run = <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) =>
  as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => (await run<T>(who, sql, args))[0] as T;
const future = (days: number) => new Date(Date.now() + days * 86400_000).toISOString();

beforeEach(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  viewer = await createUser(db, "v@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Acme', 'acme') as id")).id;
  // The owner's first workspace made them the team's Owner; editor and viewer are Members; the outsider is on no team.
  await joinTeam(db, editor, "member");
  await joinTeam(db, viewer, "member");
});

const contact = async (email: string, consent = "none", kind = "consumer") =>
  (await one<{ id: string }>({ userId: editor }, "insert into public.contacts (workspace_id, email, consent, consent_source, kind) values ($1, $2, $3::public.consent_basis, case when $3::text <> 'none' then 'test' end, $4) returning id", [ws, email, consent, kind])).id;

describe("connections (M1)", () => {
  it("allows only known providers, and owners only for mailboxes, AI keys and ad accounts", async () => {
    await expect(run({ userId: editor }, "select public.save_connection($1, 'made_up', 'x', 'x', '{}', 'v1.a', '{}')", [ws])).rejects.toThrow(/can't connect/);
    for (const p of ["gmail", "outlook", "ai_openai", "meta_ads", "google_ads"]) {
      await expect(run({ userId: editor }, "select public.save_connection($1, $2, 'x', 'x', '{}', 'v1.a', '{}')", [ws, p])).rejects.toThrow(/Owner or Admin/);
    }
    await run({ userId: editor }, "select public.save_connection($1, 'social_x', 'x', 'x', '{}', 'v1.a', '{}')", [ws]);
    const mailbox = (await one<{ id: string }>({ userId: owner }, "select public.save_connection($1, 'gmail', 'o@acme.test', 'o@acme.test', '{}', 'v1.a', '{}') as id", [ws])).id;
    await expect(run({ userId: editor }, "select public.connection_secret($1)", [mailbox])).rejects.toThrow(/not found/);
    expect(await run({ userId: editor }, "delete from public.connections where id = $1 returning id", [mailbox])).toHaveLength(0);
    expect(await run({ userId: owner }, "delete from public.connections where id = $1 returning id", [mailbox])).toHaveLength(1);
  });

  it("changes only the settings people may choose, through set_connection_settings", async () => {
    const g = (
      await one<{ id: string }>(
        { userId: editor },
        "select public.save_connection($1, 'google', 'a@acme.test', 'a', '{}', 'v1.a', $2) as id",
        [ws, JSON.stringify({ searchConsoleSites: ["sc-domain:acme.test"], analyticsProperties: [{ id: "123", name: "Acme" }] })],
      )
    ).id;
    await expect(run({ userId: editor }, "update public.connections set settings = '{}' where id = $1", [g])).rejects.toThrow(/permission denied/);
    await expect(run({ userId: editor }, "select public.set_connection_settings($1, $2)", [g, JSON.stringify({ searchConsoleSite: "sc-domain:evil.test" })])).rejects.toThrow(/from the list/);
    await expect(run({ userId: editor }, "select public.set_connection_settings($1, $2)", [g, JSON.stringify({ analyticsProperty: "999" })])).rejects.toThrow(/from the list/);
    await expect(run({ userId: outsider }, "select public.set_connection_settings($1, '{}')", [g])).rejects.toThrow(/people on the team|not found/);
    await run({ userId: editor }, "select public.set_connection_settings($1, $2)", [
      g,
      JSON.stringify({ searchConsoleSite: "sc-domain:acme.test", analyticsProperty: "123", searchConsoleSites: ["sc-domain:evil.test"], shop: "x" }),
    ]);
    const s = (await one<{ settings: Record<string, unknown> }>(svc, "select settings from public.connections where id = $1", [g])).settings;
    expect(s).toMatchObject({ searchConsoleSite: "sc-domain:acme.test", analyticsProperty: "123", searchConsoleSites: ["sc-domain:acme.test"] });
    expect(s.shop).toBeUndefined();
    await run({ userId: editor }, "select public.record_connection_error($1, 'Token expired')", [g]);
    expect(await one(svc, "select status::text, last_error from public.connections where id = $1", [g])).toEqual({ status: "error", last_error: "Token expired" });
  });
});

describe("durable unsubscribes (M2)", () => {
  it("keeps earned suppressions; only owners lift them, with a reason, audited", async () => {
    const c = await contact("v@z.test", "opted_in");
    await run(svc, "select public.unsubscribe_contact($1, $2)", [ws, c]);
    expect(await run({ userId: editor }, "select 1 from public.suppressions where value = 'v@z.test'")).toHaveLength(1);
    await expect(run({ userId: editor }, "delete from public.suppressions where value = 'v@z.test'")).rejects.toThrow(/do-not-contact/);
    await expect(run({ userId: editor }, "update public.suppressions set reason = 'manual' where value = 'v@z.test'")).rejects.toThrow(/do-not-contact/);
    await run({ userId: editor }, "insert into public.suppressions (workspace_id, value, reason) values ($1, 'manual@z.test', 'manual')", [ws]);
    expect(await run({ userId: editor }, "delete from public.suppressions where value = 'manual@z.test' returning id")).toHaveLength(1);
    await expect(run({ userId: editor }, "select public.remove_suppression($1, 'v@z.test', 'They asked to rejoin')", [ws])).rejects.toThrow(/Owner or Admin/);
    await expect(run({ userId: owner }, "select public.remove_suppression($1, 'v@z.test', '')", [ws])).rejects.toThrow(/why/);
    expect((await one<{ r: boolean }>({ userId: owner }, "select public.remove_suppression($1, 'v@z.test', 'They asked to rejoin') as r", [ws])).r).toBe(true);
    expect(await run(svc, "select 1 from public.audit_log where action = 'suppression.removed'")).toHaveLength(1);
  });

  it("brings a deleted and re-added contact back unsubscribed", async () => {
    const c = await contact("w@z.test", "opted_in");
    await run(svc, "select public.unsubscribe_contact($1, $2)", [ws, c]);
    await run({ userId: editor }, "delete from public.contacts where id = $1", [c]);
    const again = await contact("W@z.test", "opted_in");
    expect((await one<{ u: string | null }>(svc, "select unsubscribed_at as u from public.contacts where id = $1", [again])).u).not.toBeNull();
  });

  it("never restarts an unsubscribed enrollment and skips suppressed people", async () => {
    const j = (await one<{ id: string }>({ userId: editor }, "insert into public.journeys (workspace_id, name) values ($1, 'J') returning id", [ws])).id;
    const c = await contact("a@z.test", "opted_in");
    const e = (await one<{ id: string }>({ userId: editor }, "insert into public.journey_enrollments (workspace_id, journey_id, contact_id, created_by) values ($1, $2, $3, $4) returning id", [ws, j, c, editor])).id;
    await run(svc, "update public.journey_enrollments set state = 'unsubscribed' where id = $1", [e]);
    await expect(run({ userId: editor }, "update public.journey_enrollments set state = 'active' where id = $1", [e])).rejects.toThrow(/ended/);
    const blocked = await contact("b@z.test", "opted_in");
    await run({ userId: editor }, "insert into public.suppressions (workspace_id, value, reason) values ($1, 'z.test', 'manual')", [ws]);
    expect(await run({ userId: editor }, "insert into public.journey_enrollments (workspace_id, journey_id, contact_id, created_by) values ($1, $2, $3, $4) returning id", [ws, j, blocked, editor])).toHaveLength(0);
  });
});

describe("consent (M3, per channel)", () => {
  it("changes consent only through set_contact_consent, which records evidence", async () => {
    const c = await contact("c@z.test");
    await expect(run({ userId: editor }, "update public.contacts set consent = 'opted_in' where id = $1", [c])).rejects.toThrow(/permission denied/);
    await expect(run({ userId: editor }, "select public.set_contact_consent($1, 'opted_in', 'phone call', null)", [c])).rejects.toThrow(/wording/);
    await expect(run({ userId: editor }, "select public.set_contact_consent($1, 'legitimate_interest', 'existing client', null, array['sms'])", [c])).rejects.toThrow(/opt-in/);
    await run({ userId: editor }, "select public.set_contact_consent($1, 'opted_in', 'paper form 12 May', 'Yes, text me offers from Acme.', array['email', 'sms'])", [c]);
    const rows = await run<{ channel: string; wording: string; recorded_by: string }>({ userId: viewer }, "select channel, wording, recorded_by from public.contact_consents where contact_id = $1 order by channel", [c]);
    expect(rows).toEqual([
      { channel: "email", wording: "Yes, text me offers from Acme.", recorded_by: editor },
      { channel: "sms", wording: "Yes, text me offers from Acme.", recorded_by: editor },
    ]);
    expect(await one(svc, "select consent::text, marketing_channels from public.contacts where id = $1", [c])).toEqual({ consent: "opted_in", marketing_channels: ["email", "sms"] });
    expect((await one<{ ok: boolean }>(svc, "select public.contact_marketing_ok($1, 'whatsapp') as ok", [c])).ok).toBe(false);
  });

  it("records evidence for contacts added with consent", async () => {
    const c = await contact("d@z.test", "customer", "business");
    expect(await run(svc, "select basis::text, source from public.contact_consents where contact_id = $1", [c])).toEqual([{ basis: "customer", source: "test" }]);
  });
});

describe("landing page form (M3)", () => {
  const DOC = JSON.stringify({
    root: { props: {} },
    content: [
      {
        type: "LeadForm",
        props: {
          id: "LeadForm-1",
          consentText: "I agree to {business} replying to my enquiry.",
          marketingText: "Send me news from {business}, {address}. Unsubscribe any time.",
          privacyUrl: "https://acme.test/privacy",
        },
      },
    ],
  });
  const submit = (who: Who, email: string, enquiry: boolean, marketing: boolean) =>
    one<{ id: string }>(who, "select public.submit_landing_form('acme', 'p', 'LeadForm-1', $1, $2, $3) as id", [JSON.stringify({ email }), enquiry, marketing]);

  beforeEach(async () => {
    await run(svc, "update public.business_profiles set postal_address = '1 High St, Leeds' where workspace_id = $1", [ws]);
    const page = (await one<{ id: string }>({ userId: editor }, "insert into public.landing_pages (workspace_id, slug, title, data) values ($1, 'p', 'P', $2) returning id", [ws, DOC])).id;
    const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_page_publish($1) as id", [page])).id;
    await run({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
  });

  it("is for the server only, and takes the wording from the published page", async () => {
    await expect(submit({ role: "anon" }, "x@y.test", true, true)).rejects.toThrow(/permission denied/);
    const sid = (await submit(svc, "x@y.test", true, true)).id;
    const s = await one<{ consent_text: string; marketing_consent_text: string }>(svc, "select consent_text, marketing_consent_text from public.page_submissions where id = $1", [sid]);
    expect(s).toEqual({ consent_text: "I agree to Acme replying to my enquiry.", marketing_consent_text: "Send me news from Acme, 1 High St, Leeds. Unsubscribe any time." });
    const c = await one<{ id: string; consent: string; marketing_channels: string[] }>(svc, "select id, consent::text, marketing_channels from public.contacts where email = 'x@y.test'");
    expect(c).toMatchObject({ consent: "opted_in", marketing_channels: ["email"] });
    expect(await run(svc, "select purpose, wording from public.contact_consents where contact_id = $1 order by purpose", [c.id])).toEqual([
      { purpose: "enquiry", wording: "I agree to Acme replying to my enquiry." },
      { purpose: "marketing", wording: "Send me news from Acme, 1 High St, Leeds. Unsubscribe any time." },
    ]);
  });

  it("never makes an enquiry a marketing opt-in, and never upgrades an existing contact", async () => {
    await submit(svc, "enq@y.test", true, false);
    expect(await one(svc, "select consent::text from public.contacts where email = 'enq@y.test'")).toEqual({ consent: "none" });
    const existing = await contact("known@y.test");
    await submit(svc, "known@y.test", true, true);
    expect(await one(svc, "select consent::text, marketing_channels from public.contacts where id = $1", [existing])).toEqual({ consent: "none", marketing_channels: null });
    const req = await one<{ evidence: { applied: boolean } }>(svc, "select evidence from public.contact_consents where contact_id = $1 and purpose = 'marketing'", [existing]);
    expect(req.evidence.applied).toBe(false);
  });

  it("goes dark for a suspended workspace and needs a privacy link to publish", async () => {
    await run(svc, "update public.workspaces set suspended_at = now() where id = $1", [ws]);
    expect(await run({ role: "anon" }, "select * from public.get_published_page('acme', 'p')")).toHaveLength(0);
    await expect(submit(svc, "s@y.test", true, false)).rejects.toThrow(/isn't published/);
    await run(svc, "update public.workspaces set suspended_at = null where id = $1", [ws]);
    const bare = JSON.stringify({ root: { props: {} }, content: [{ type: "LeadForm", props: { id: "F" } }] });
    const page = (await one<{ id: string }>({ userId: editor }, "insert into public.landing_pages (workspace_id, slug, title, data) values ($1, 'q', 'Q', $2) returning id", [ws, bare])).id;
    await expect(run({ userId: editor }, "select public.request_page_publish($1)", [page])).rejects.toThrow(/privacy notice/);
  });
});

describe("approved media (H3)", () => {
  it("can't be overwritten or deleted while a post waits, is approved or is scheduled", async () => {
    const name = `ws/${ws}/a.png`;
    await run({ userId: editor }, "insert into storage.objects (bucket_id, name) values ('content-media', $1)", [name]);
    await run(svc, "insert into public.content_items (workspace_id, title, status, scheduled_at, media_urls) values ($1, 'Post', 'idea', null, $2)", [ws, [`storage:${name}`]]);
    expect(await run({ userId: editor }, "update storage.objects set metadata = '{}' where name = $1 returning id", [name])).toHaveLength(1);
    await run(svc, "update public.content_items set status = 'scheduled', scheduled_at = $2 where workspace_id = $1", [ws, future(1)]);
    expect(await run({ userId: editor }, "update storage.objects set metadata = '{\"swapped\": true}' where name = $1 returning id", [name])).toHaveLength(0);
    expect(await run({ userId: editor }, "delete from storage.objects where name = $1 returning id", [name])).toHaveLength(0);
  });
});

describe("journey sender (M5)", () => {
  it("pauses an active journey when the sender behind it changes", async () => {
    const j = (await one<{ id: string }>({ userId: editor }, "insert into public.journeys (workspace_id, name, postal_address) values ($1, 'J', '1 High St') returning id", [ws])).id;
    await run({ userId: editor }, "insert into public.journey_steps (workspace_id, journey_id, subject, body) values ($1, $2, 'Hi', 'Hello')", [ws, j]);
    const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_journey_activation($1) as id", [j])).id;
    await run({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
    expect((await one<{ status: string }>(svc, "select status::text from public.journeys where id = $1", [j])).status).toBe("active");
    await run(svc, "update public.business_profiles set postal_address = '9 Other Road, York' where workspace_id = $1", [ws]);
    expect((await one<{ status: string }>(svc, "select status::text from public.journeys where id = $1", [j])).status).toBe("active");
    await run(svc, "update public.business_profiles set sender_name = 'Acme Deals' where workspace_id = $1", [ws]);
    expect(await one(svc, "select status::text, paused_reason from public.journeys where id = $1", [j])).toMatchObject({ status: "paused", paused_reason: expect.stringMatching(/sender details changed/) });
  });
});

describe("deleting people and workspaces (M7)", () => {
  it("lets a person be deleted, keeping what they made", async () => {
    const c = await contact("e1@z.test");
    await db.query("delete from auth.users where id = $1", [editor]);
    expect(await one(svc, "select created_by from public.contacts where id = $1", [c])).toEqual({ created_by: null });
  });

  it("stops the team's Owner until they hand over ownership, and audits a workspace deletion on the platform", async () => {
    expect(await run<{ slug: string }>({ userId: owner }, "select slug from public.account_deletion_blockers()")).toEqual([{ slug: "acme" }]);
    expect(await run({ userId: editor }, "select slug from public.account_deletion_blockers()")).toEqual([]);
    await expect(db.query("delete from auth.users where id = $1", [owner])).rejects.toThrow(/exactly one Owner/);
    await expect(run({ userId: editor }, "select public.delete_workspace($1, 'Acme')", [ws])).rejects.toThrow(/not found/);
    await expect(run({ userId: owner }, "select public.delete_workspace($1, 'acme')", [ws])).rejects.toThrow(/exactly/);
    await contact("gone@z.test");
    await run({ userId: owner }, "select public.delete_workspace($1, 'Acme')", [ws]);
    expect(await run(svc, "select 1 from public.workspaces where id = $1", [ws])).toHaveLength(0);
    expect(await run(svc, "select 1 from public.audit_log where workspace_id = $1", [ws])).toHaveLength(0);
    expect(await run(svc, "select target_id from public.audit_log where action = 'workspace.deleted'")).toEqual([{ target_id: ws }]);
    // Once someone else is Owner, the old Owner (now an Admin) can go.
    await run({ userId: owner }, "select public.team_transfer_ownership($1)", [editor]);
    expect(await run({ userId: owner }, "select slug from public.account_deletion_blockers()")).toEqual([]);
    await db.query("delete from auth.users where id = $1", [owner]);
  });
});

describe("API keys", () => {
  it("stop working when their creator is no longer an Owner or Admin", async () => {
    const legacy: Who = { userId: owner, role: "service_role" };
    const k = await one<{ id: string; key: string }>(legacy, "select * from public.create_api_key($1, 'k', array['read'])", [ws]);
    const hash = (await one<{ h: string }>(svc, "select encode(sha256(convert_to($1, 'UTF8')), 'hex') as h", [k.key])).h;
    expect(await run(svc, "select key_id from public.resolve_api_key($1)", [hash])).toHaveLength(1);
    // Handing over ownership leaves the old Owner an Admin: the key still works.
    await run({ userId: owner }, "select public.team_transfer_ownership($1)", [editor]);
    expect(await run(svc, "select key_id from public.resolve_api_key($1)", [hash])).toHaveLength(1);
    // Made a Member: the key is revoked.
    await run({ userId: editor }, "select public.team_set_role($1, 'member')", [owner]);
    expect(await run(svc, "select key_id from public.resolve_api_key($1)", [hash])).toHaveLength(0);
    expect((await one<{ r: string | null }>(svc, "select revoked_at as r from public.api_keys where id = $1", [k.id])).r).not.toBeNull();
  });
});

describe("billing (M9)", () => {
  it("ends free periods that ran out", async () => {
    await run(svc, "update public.workspaces set plan = 'growth', plan_free_until = now() - interval '1 day' where id = $1", [ws]);
    expect((await one<{ n: number }>(svc, "select public.expire_free_plans() as n")).n).toBe(1);
    expect(await one(svc, "select plan, plan_free_until from public.workspaces where id = $1", [ws])).toEqual({ plan: "free", plan_free_until: null });
  });

  it("takes back refunded top-up credits once, never below zero", async () => {
    await run(svc, "select public.add_topup_credits($1, 'ord_1', 1000)", [ws]);
    expect((await one<{ n: number }>(svc, "select public.refund_topup_credits($1, 'ord_1', 0.5) as n", [ws])).n).toBe(500);
    expect((await one<{ n: number }>(svc, "select public.refund_topup_credits($1, 'ord_1', 0.5) as n", [ws])).n).toBe(0);
    await run(svc, "insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, -400, 'spent', 'spent')", [ws]);
    expect((await one<{ n: number }>(svc, "select public.refund_topup_credits($1, 'ord_1', 1) as n", [ws])).n).toBe(100);
    expect(Number((await one<{ b: number }>({ userId: owner }, "select public.credit_balance($1) as b", [ws])).b)).toBe(0);
    expect((await one<{ n: number }>(svc, "select public.refund_topup_credits($1, 'unknown', 1) as n", [ws])).n).toBe(0);
  });
});

describe("lows", () => {
  it("needs a confirmed email to accept an invite", async () => {
    const late = await createUser(db, "late@example.com");
    await db.query("update auth.users set email_confirmed_at = null where id = $1", [late]);
    await run({ userId: owner }, "select public.create_invite($1, 'late@example.com', 'editor', 'tok-hash')", [ws]);
    await expect(run({ userId: late }, "select public.accept_invite('tok-hash')")).rejects.toThrow(/Confirm your email/);
    await db.query("update auth.users set email_confirmed_at = now() where id = $1", [late]);
    await run({ userId: late }, "select public.accept_invite('tok-hash')");
  });

  it("records who created a row as whoever is signed in", async () => {
    const id = (await one<{ id: string }>({ userId: editor }, "insert into public.contacts (workspace_id, email, created_by) values ($1, 'f@z.test', $2) returning id", [ws, owner])).id;
    expect(await one(svc, "select created_by from public.contacts where id = $1", [id])).toEqual({ created_by: editor });
  });

  it("only follows plain http(s) links, and none for a suspended workspace", async () => {
    await expect(run(svc, "insert into public.tracked_links (workspace_id, code, destination) values ($1, 'badlink', 'https://a b')", [ws])).rejects.toThrow(/check constraint/);
    await run(svc, "insert into public.tracked_links (workspace_id, code, destination) values ($1, 'oklink', 'https://acme.test/x?y=1')", [ws]);
    expect(await one({ role: "anon" }, "select public.follow_link('oklink') as d")).toEqual({ d: "https://acme.test/x?y=1" });
    await run(svc, "update public.workspaces set suspended_at = now() where id = $1", [ws]);
    expect(await one({ role: "anon" }, "select public.follow_link('oklink') as d")).toEqual({ d: null });
  });
});

describe("erasure and retention", () => {
  it("erases a person and every copy, keeping only a hashed suppression", async () => {
    const c = await contact("gdpr@z.test", "opted_in");
    const page = (await one<{ id: string }>(svc, "insert into public.landing_pages (workspace_id, slug, title) values ($1, 'e', 'E') returning id", [ws])).id;
    await run(svc, "insert into public.page_submissions (page_id, workspace_id, fields, contact_id) values ($1, $2, '{\"email\": \"gdpr@z.test\"}', $3)", [page, ws, c]);
    await run(svc, "insert into public.message_receipts (workspace_id, contact_id, channel, to_address, idempotency_key) values ($1, $2, 'email', 'gdpr@z.test', repeat('a', 64))", [ws, c]);
    await expect(run({ userId: outsider }, "select public.erase_contact($1)", [c])).rejects.toThrow(/people on the team|not found/);
    await run({ userId: editor }, "select public.erase_contact($1)", [c]);
    expect(await run(svc, "select 1 from public.contacts where id = $1", [c])).toHaveLength(0);
    expect(await run(svc, "select fields from public.page_submissions where workspace_id = $1", [ws])).toEqual([{ fields: { erased: true } }]);
    expect(await run(svc, "select to_address from public.message_receipts where workspace_id = $1", [ws])).toEqual([{ to_address: "erased" }]);
    const sup = await run<{ value: string }>(svc, "select value from public.suppressions where workspace_id = $1", [ws]);
    expect(sup).toHaveLength(1);
    expect(sup[0]!.value).toMatch(/^sha256:[0-9a-f]{64}$/);
    // Added again later: back on the plain list, unsubscribed.
    const again = await contact("gdpr@z.test", "opted_in");
    expect((await one<{ u: string | null }>(svc, "select unsubscribed_at as u from public.contacts where id = $1", [again])).u).not.toBeNull();
    expect((await one<{ s: boolean }>({ userId: editor }, "select public.is_suppressed($1, 'gdpr@z.test') as s", [ws])).s).toBe(true);
  });

  it("keeps no suppression when asked not to, unless the person had unsubscribed", async () => {
    const plain = await contact("plain@z.test", "opted_in");
    const unsub = await contact("unsub@z.test", "opted_in");
    await run(svc, "update public.contacts set unsubscribed_at = now() where id = $1", [unsub]);
    await run({ userId: owner }, "select public.erase_contact($1, false)", [plain]);
    await run({ userId: owner }, "select public.erase_contact($1, false)", [unsub]);
    expect(await run(svc, "select 1 from public.contacts where id in ($1, $2)", [plain, unsub])).toHaveLength(0);
    expect((await one<{ s: boolean }>(svc, "select public.address_suppressed($1, 'plain@z.test') as s", [ws])).s).toBe(false);
    expect((await one<{ s: boolean }>(svc, "select public.address_suppressed($1, 'unsub@z.test') as s", [ws])).s).toBe(true);
    const sup = await run<{ value: string }>(svc, "select value from public.suppressions where workspace_id = $1", [ws]);
    expect(sup.every((r) => r.value.startsWith("sha256:"))).toBe(true);
  });

  it("prunes idle contacts without consent after 12 months", async () => {
    const idle = await contact("idle@z.test");
    const kept = await contact("kept@z.test", "opted_in");
    await run(svc, "update public.contacts set created_at = now() - interval '13 months', updated_at = now() - interval '13 months' where id in ($1, $2)", [idle, kept]);
    await run(svc, "select * from public.prune_old_rows()");
    expect((await run<{ id: string }>(svc, "select id from public.contacts where id in ($1, $2)", [idle, kept])).map((r) => r.id)).toEqual([kept]);
  });
});

describe("cold outreach rules", () => {
  it("leaves out free-mail addresses and unpublished Canadian addresses, and says where each was found", async () => {
    const co = (await one<{ id: string }>({ userId: editor }, "insert into public.companies (workspace_id, name, domain, country) values ($1, 'Maple', 'maple.ca', 'Canada') returning id", [ws])).id;
    const uk = (await one<{ id: string }>({ userId: editor }, "insert into public.companies (workspace_id, name, domain, country) values ($1, 'Smile', 'smile.co.uk', 'GB') returning id", [ws])).id;
    const add = (company: string, email: string, enrichment = {}) =>
      run({ userId: editor }, "insert into public.contacts (workspace_id, company_id, email, kind, email_status, enrichment) values ($1, $2, $3, 'business', 'valid', $4)", [ws, company, email, JSON.stringify(enrichment)]);
    await add(uk, "ann@smile.co.uk");
    await add(uk, "bob.smile@gmail.com");
    await add(co, "guess@maple.ca");
    await add(co, "shown@maple.ca", { email: { source: "website", url: "https://maple.ca/contact" } });
    const list = (await one<{ id: string }>({ userId: editor }, "insert into public.lead_lists (workspace_id, name, kind, filters) values ($1, 'All', 'filter', '{}') returning id", [ws])).id;
    const b = (await one<{ id: string }>({ userId: editor }, "select public.create_outreach_batch($1, 'B', $2, true) as id", [ws, list])).id;
    const items = await run<{ email: string; legal_basis: string; email_source_url: string | null; notice: string }>(
      svc,
      "select email, legal_basis, email_source_url, vars ->> 'notice' as notice from public.outreach_items where batch_id = $1 order by email",
      [b],
    );
    expect(items.map((i) => [i.email, i.legal_basis, i.email_source_url])).toEqual([
      ["ann@smile.co.uk", "legitimate_interest", null],
      ["shown@maple.ca", "conspicuous_publication", "https://maple.ca/contact"],
    ]);
    expect(items[1]!.notice).toMatch(/found your work address on https:\/\/maple\.ca\/contact/);
    expect(items[0]!.notice).toMatch(/reply "stop"/);
  });

  it("keeps managed sending behind the platform switch (on since the legal sign-off) and a pool mailbox", async () => {
    expect((await one<{ e: boolean }>(svc, "select public.outreach_managed_enabled() as e")).e).toBe(true);
    await expect(run({ userId: owner }, "select public.outreach_managed_enabled()")).rejects.toThrow(/permission denied/);
    // On, but no pool mailbox yet: nothing to send with.
    expect((await one<{ m: { mode: string; managed_available: boolean } }>({ userId: editor }, "select public.outreach_sending($1) as m", [ws])).m).toMatchObject({
      mode: "unavailable",
      managed_available: false,
    });
    await run(svc, "update public.platform_settings set value = 'false' where key = 'outreach_managed_enabled'");
    expect((await one<{ e: boolean }>(svc, "select public.outreach_managed_enabled() as e")).e).toBe(false);
    await run(svc, "update public.platform_settings set value = 'true' where key = 'outreach_managed_enabled'");
  });
});

describe("ad special categories", () => {
  it("are part of the approval and block housing, employment, credit and political ads", async () => {
    const acc = (
      await one<{ id: string }>(
        { userId: editor },
        "insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency, time_zone) values ($1, 'meta', '123456', 'Main', 'GBP', 'Europe/London') returning id",
        [ws],
      )
    ).id;
    await run({ userId: owner }, "select public.set_ad_spend_cap($1, 100000, 'GBP')", [ws]);
    const d = (
      await one<{ id: string }>(
        { userId: editor },
        `insert into public.ad_campaign_drafts (workspace_id, ad_account_id, name, landing_url, currency, daily_budget_minor, lifetime_cap_minor, start_at, end_at, creatives, audience, special_categories)
         values ($1, $2, 'Flats', 'https://acme.test', 'GBP', 1000, 10000, $3, $4, $5, '{"countries": ["GB"]}', '{"housing": "yes", "employment": "no", "credit": "no", "social_issues": "no"}') returning id`,
        [ws, acc, future(1), future(10), JSON.stringify([{ headlines: ["Oak tables", "Made in Leeds", "Free delivery"], descriptions: ["Solid oak.", "Order today."], primaryTexts: ["Spring sale"] }])],
      )
    ).id;
    await expect(run({ userId: editor }, "select public.request_ad_campaign_launch($1)", [d])).rejects.toThrow(/can't run housing/);
    await expect(run({ userId: editor }, "update public.ad_campaign_drafts set special_categories = '{\"housing\": \"maybe\"}' where id = $1", [d])).rejects.toThrow(/check constraint/);
  });

  it("queues a pause for a campaign the worker is launching instead of dropping it to draft (M6)", async () => {
    const acc = (
      await one<{ id: string }>(
        { userId: editor },
        "insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency, time_zone) values ($1, 'meta', '654321', 'Main', 'GBP', 'Europe/London') returning id",
        [ws],
      )
    ).id;
    await run({ userId: owner }, "select public.set_ad_spend_cap($1, 100000, 'GBP')", [ws]);
    const draft = async () => {
      const d = (
        await one<{ id: string }>(
          { userId: editor },
          `insert into public.ad_campaign_drafts (workspace_id, ad_account_id, name, landing_url, currency, daily_budget_minor, lifetime_cap_minor, start_at, end_at, creatives, audience)
           values ($1, $2, 'Tables', 'https://acme.test', 'GBP', 1000, 10000, $3, $4, $5, '{"countries": ["GB"]}') returning id`,
          [ws, acc, future(1), future(10), JSON.stringify([{ headlines: ["Oak tables", "Made in Leeds", "Free delivery"], descriptions: ["Solid oak.", "Order today."], primaryTexts: ["Spring sale"] }])],
        )
      ).id;
      const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_ad_campaign_launch($1) as id", [d])).id;
      await run({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
      return d;
    };
    const launching = await draft();
    await run(svc, "update public.ad_campaign_drafts set launch_token = gen_random_uuid(), launch_claimed_at = now() where id = $1", [launching]);
    expect((await one<{ s: string }>({ userId: editor }, "select public.request_ad_pause($1)::text as s", [launching])).s).toBe("approved");
    expect((await one<{ p: string | null }>(svc, "select pause_requested_at as p from public.ad_campaign_drafts where id = $1", [launching])).p).not.toBeNull();
    const waiting = await draft();
    expect((await one<{ s: string }>({ userId: editor }, "select public.request_ad_pause($1)::text as s", [waiting])).s).toBe("draft");
  });
});
