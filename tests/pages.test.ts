import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let rival: string;
let outsider: string;
let ws: string;
let rivalWs: string;
let page: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };

const newWorkspace = (userId: string, slug: string) =>
  as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace($1, $1) as id", [slug])).rows[0].id);

const one = async <T>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows[0]);
const all = async <T>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);

const DOC = (headline: string) =>
  JSON.stringify({
    root: { props: { title: "Spring offer" } },
    content: [
      { type: "Hero", props: { id: "Hero-1", headline } },
      {
        type: "LeadForm",
        props: {
          id: "LeadForm-1",
          consentText: "I agree to {business} contacting me about my enquiry.",
          marketingText: "Send me offers by email from {business}, {address}. I can unsubscribe at any time.",
          privacyUrl: "https://acme.example/privacy",
        },
      },
    ],
  });

const pageRow = (id = page) =>
  one<{ status: string; published_data: { content: { props: { headline: string } }[] } | null; publish_approval_id: string | null }>(
    { role: "service_role" },
    "select status, published_data, publish_approval_id from public.landing_pages where id = $1",
    [id],
  );

// The server action calls the form with the service role; consent here ticks both boxes.
const submit = (fields: Record<string, unknown>, consent = true, slug = "spring", wsSlug = "acme") =>
  one<{ id: string }>(
    { role: "service_role" },
    "select public.submit_landing_form($1, $2, 'LeadForm-1', $3, $4, $5) as id",
    [wsSlug, slug, JSON.stringify(fields), consent, consent],
  );

const publish = async (id = page) => {
  const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_page_publish($1) as id", [id])).id;
  await as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, true)", [appr]));
  return appr;
};

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  // Not on the team: sees and changes nothing.
  outsider = await createUser(db, "x@example.com");
  ws = await newWorkspace(owner, "acme");
  await joinTeam(db, rival, "admin");
  rivalWs = await newWorkspace(rival, "rival");
  await as(db, { role: "service_role" }, (tx) =>
    // Editors and viewers became Members (20261201060000).
    tx.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')", [ws, editor, viewer]),
  );
  page = (
    await one<{ id: string }>(
      { userId: editor },
      "insert into public.landing_pages (workspace_id, slug, title, data, created_by) values ($1, 'spring', 'Spring offer', $2, $3) returning id",
      [ws, DOC("Ten percent off"), editor],
    )
  ).id;
});

describe("landing pages", () => {
  it("keeps people outside the team and visitors out", async () => {
    expect(await all({ userId: outsider }, "select id from public.landing_pages")).toHaveLength(0);
    await expect(
      as(db, { userId: outsider }, (tx) => tx.query("select public.request_page_publish($1)", [page])),
    ).rejects.toThrow(/not found/);
    const moved = await all({ userId: outsider }, "update public.landing_pages set title = 'x' where id = $1 returning id", [page]);
    expect(moved).toHaveLength(0);
    for (const table of ["landing_pages", "page_submissions", "page_views"]) {
      await expect(as(db, { role: "anon" }, (tx) => tx.query(`select * from public.${table}`))).rejects.toThrow(/permission denied/);
    }
    await expect(
      as(db, { userId: outsider }, (tx) =>
        tx.query("insert into public.landing_pages (workspace_id, slug, title) values ($1, 'x', 'X')", [ws]),
      ),
    ).rejects.toThrow(/row-level security/);
    expect(rivalWs).toBeTruthy();
  });

  it("lets every Member read it, and people outside the team neither edit nor publish", async () => {
    expect(await all({ userId: viewer }, "select id from public.landing_pages")).toHaveLength(1);
    expect(await all({ userId: rival }, "select id from public.landing_pages")).toHaveLength(1);
    const changed = await all({ userId: outsider }, "update public.landing_pages set title = 'Hacked' returning id");
    expect(changed).toHaveLength(0);
    await expect(
      as(db, { userId: outsider }, (tx) => tx.query("select public.request_page_publish($1)", [page])),
    ).rejects.toThrow(/not found/);
  });

  it("can't be published or snapshotted directly", async () => {
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("update public.landing_pages set status = 'published' where id = $1", [page])),
    ).rejects.toThrow(/permission denied/);
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("update public.landing_pages set published_data = data where id = $1", [page])),
    ).rejects.toThrow(/permission denied/);
    await expect(
      as(db, { userId: owner }, (tx) =>
        tx.query("insert into public.landing_pages (workspace_id, slug, title, status) values ($1, 'sneaky', 'Sneaky', 'published')", [ws]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("isn't visible to visitors before it's published", async () => {
    expect(await all({ role: "anon" }, "select * from public.get_published_page('acme', 'spring')")).toHaveLength(0);
    await expect(submit({ email: "early@example.com" })).rejects.toThrow(/isn't published/);
    await as(db, { role: "anon" }, (tx) => tx.query("select public.record_page_view('acme', 'spring')"));
    expect(await all({ role: "service_role" }, "select * from public.page_views")).toHaveLength(0);
  });

  it("goes live only with the exact content that was approved", async () => {
    const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_page_publish($1) as id", [page])).id;
    const a = await one<{ kind: string; status: string; payload_hash: string }>(
      { userId: viewer },
      "select kind, status, payload_hash from public.approvals where id = $1",
      [appr],
    );
    expect(a.kind).toBe("page.publish");
    expect(a.status).toBe("pending");
    // A Member asked; a Member can't approve.
    await expect(as(db, { userId: editor }, (tx) => tx.query("select public.decide_approval($1, true)", [appr]))).rejects.toThrow(/Only an Owner or Admin can approve/);
    expect(a.payload_hash).toMatch(/^[0-9a-f]{64}$/);
    expect((await pageRow()).status).toBe("draft");

    // Editing while the request waits expires it.
    await as(db, { userId: editor }, (tx) => tx.query("update public.landing_pages set data = $2 where id = $1", [page, DOC("Fifteen percent off")]));
    const expired = await one<{ status: string }>({ userId: owner }, "select status from public.approvals where id = $1", [appr]);
    expect(expired.status).toBe("expired");
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, true)", [appr]))).rejects.toThrow(/already decided/);
    expect((await pageRow()).status).toBe("draft");

    // Changing only the SEO title also counts as a change.
    const appr2 = (await one<{ id: string }>({ userId: editor }, "select public.request_page_publish($1) as id", [page])).id;
    await as(db, { userId: editor }, (tx) => tx.query("update public.landing_pages set seo_title = 'Spring sale' where id = $1", [page]));
    expect((await one<{ status: string }>({ userId: owner }, "select status from public.approvals where id = $1", [appr2])).status).toBe("expired");

    // A fresh request approved by the owner copies the content.
    await publish();
    const live = await pageRow();
    expect(live.status).toBe("published");
    expect(live.published_data?.content[0].props.headline).toBe("Fifteen percent off");
    expect(live.publish_approval_id).toBeNull();

    const pub = await one<{ data: { content: unknown[] }; seo: { seo_title: string }; workspace_name: string }>(
      { role: "anon" },
      "select * from public.get_published_page('acme', 'spring')",
    );
    expect(pub.workspace_name).toBe("acme");
    expect(pub.seo.seo_title).toBe("Spring sale");
    expect(pub.data.content).toHaveLength(2);

    const audit = await all<{ action: string }>({ userId: owner }, "select action from public.audit_log where target_id = $1 order by id", [page]);
    expect(audit.map((r) => r.action)).toContain("page.published");
  });

  it("keeps showing the approved version while the draft changes", async () => {
    await as(db, { userId: editor }, (tx) => tx.query("update public.landing_pages set data = $2 where id = $1", [page, DOC("Draft headline")]));
    const live = await pageRow();
    expect(live.status).toBe("published");
    expect(live.published_data?.content[0].props.headline).toBe("Fifteen percent off");

    // A rejected request changes nothing.
    const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_page_publish($1) as id", [page])).id;
    await as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, false, 'Not yet')", [appr]));
    expect((await pageRow()).published_data?.content[0].props.headline).toBe("Fifteen percent off");

    // Approving it brings the draft live.
    await publish();
    expect((await pageRow()).published_data?.content[0].props.headline).toBe("Draft headline");
    await expect(
      as(db, { userId: editor }, (tx) => tx.query("select public.request_page_publish($1)", [page])),
    ).rejects.toThrow(/already live/);
  });

  it("refuses to publish an empty page", async () => {
    const empty = (
      await one<{ id: string }>({ userId: editor }, "insert into public.landing_pages (workspace_id, slug, title) values ($1, 'empty', 'Empty') returning id", [ws])
    ).id;
    await expect(
      as(db, { userId: editor }, (tx) => tx.query("select public.request_page_publish($1)", [empty])),
    ).rejects.toThrow(/at least one block/);
  });

  it("turns form responses into contacts with the consent given", async () => {
    const sid = (await submit({ name: " Ana Lee ", email: "Ana@Example.com", phone: "0113 496 0000", message: "Hi", extra: "dropped" })).id;
    const sub = await one<{ fields: Record<string, string>; consent: boolean; consent_text: string; contact_id: string }>(
      { userId: viewer },
      "select fields, consent, consent_text, contact_id from public.page_submissions where id = $1",
      [sid],
    );
    expect(sub.fields).toEqual({ name: "Ana Lee", email: "Ana@Example.com", phone: "0113 496 0000", message: "Hi" });
    expect(sub.consent).toBe(true);
    expect(sub.consent_text).toMatch(/I agree/);
    const c = await one<{ email: string; full_name: string; consent: string; consent_source: string }>(
      { userId: owner },
      "select email, full_name, consent, consent_source from public.contacts where id = $1",
      [sub.contact_id],
    );
    expect(c).toEqual({ email: "ana@example.com", full_name: "Ana Lee", consent: "opted_in", consent_source: "landing_page:spring" });

    // The same person again without ticking the box: same contact, consent kept.
    const sid2 = (await submit({ email: "ana@example.com", message: "Again" }, false)).id;
    const sub2 = await one<{ contact_id: string; consent: boolean }>({ userId: owner }, "select contact_id, consent from public.page_submissions where id = $1", [sid2]);
    expect(sub2).toEqual({ contact_id: sub.contact_id, consent: false });
    expect((await one<{ consent: string }>({ userId: owner }, "select consent from public.contacts where id = $1", [sub.contact_id])).consent).toBe("opted_in");

    // Someone new who didn't tick the box gets no consent.
    const sid3 = (await submit({ email: "bo@example.com" }, false)).id;
    const c3 = await one<{ consent: string }>(
      { userId: owner },
      "select c.consent from public.contacts c join public.page_submissions s on s.contact_id = c.id where s.id = $1",
      [sid3],
    );
    expect(c3.consent).toBe("none");

    // Rivals see none of it.
    expect(await all({ userId: outsider }, "select id from public.page_submissions")).toHaveLength(0);
  });

  it("checks and caps what visitors send", async () => {
    await expect(submit({ name: "No contact route" })).rejects.toThrow(/email address or phone/);
    await expect(submit({ email: "not-an-email" })).rejects.toThrow(/valid email/);
    await expect(submit({ email: "a@example.com", message: "x".repeat(5001) })).rejects.toThrow(/too long/);
    await expect(submit({ email: "a@example.com" }, true, "nope")).rejects.toThrow(/isn't published/);
    await expect(submit({ email: "a@example.com" }, true, "spring", "rival")).rejects.toThrow(/isn't published/);
    // Visitors can't write the tables themselves.
    await expect(
      as(db, { role: "anon" }, (tx) =>
        tx.query("insert into public.page_submissions (page_id, workspace_id) values ($1, $2)", [page, ws]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("limits each page to 30 responses a minute", async () => {
    const before = (await one<{ n: number }>({ role: "service_role" }, "select count(*)::int as n from public.page_submissions where page_id = $1 and created_at > now() - interval '1 minute'", [page])).n;
    for (let i = before; i < 30; i++) await submit({ email: `burst${i}@example.com` });
    await expect(submit({ email: "one-too-many@example.com" })).rejects.toThrow(/Too many responses/);
  });

  it("counts views of published pages only", async () => {
    await as(db, { role: "anon" }, async (tx) => {
      await tx.query("select public.record_page_view('acme', 'spring')");
      await tx.query("select public.record_page_view('acme', 'spring')");
      await tx.query("select public.record_page_view('acme', 'empty')");
    });
    const views = await all<{ views: number }>({ userId: viewer }, "select views from public.page_views where page_id = $1", [page]);
    expect(views).toEqual([{ views: 2 }]);
    expect(await all({ userId: outsider }, "select * from public.page_views")).toHaveLength(0);
  });

  it("can be taken down without an approval, by anyone on the team", async () => {
    await expect(as(db, { userId: outsider }, (tx) => tx.query("select public.unpublish_page($1)", [page]))).rejects.toThrow(/not found/);
    await as(db, { userId: editor }, (tx) => tx.query("select public.unpublish_page($1)", [page]));
    expect((await pageRow()).status).toBe("draft");
    expect(await all({ role: "anon" }, "select * from public.get_published_page('acme', 'spring')")).toHaveLength(0);
  });

  it("keeps slugs unique per workspace", async () => {
    await expect(
      as(db, { userId: editor }, (tx) => tx.query("insert into public.landing_pages (workspace_id, slug, title) values ($1, 'spring', 'Again')", [ws])),
    ).rejects.toThrow(/duplicate key/);
    await as(db, { userId: rival }, (tx) => tx.query("insert into public.landing_pages (workspace_id, slug, title) values ($1, 'spring', 'Theirs')", [rivalWs]));
    await expect(
      as(db, { userId: editor }, (tx) => tx.query("insert into public.landing_pages (workspace_id, slug, title) values ($1, 'Bad Slug', 'Bad')", [ws])),
    ).rejects.toThrow(/check constraint/);
  });
});
