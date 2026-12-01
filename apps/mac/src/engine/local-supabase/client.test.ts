import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalAuthCore } from "./auth-core";
import { createLocalClient, personCaller, serviceCaller } from "./client";
import { createGateway, type Gateway } from "./gateway";
import { openLocalPg, type LocalPg } from "./pg";
import { loadSchema } from "./schema";
import { MemoryObjectStore } from "./storage-core";

// The data API stage 4 builds on: supabase-js calling the local Supabase
// stand-in in-process (no HTTP), with row-level security per caller.

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");

let pg: LocalPg;
let gateway: Gateway;
let auth: LocalAuthCore;
let a: { id: string; email: string };
let b: { id: string; email: string };

beforeAll(async () => {
  pg = await openLocalPg(null, MIGRATIONS);
  let key: string | null = null;
  auth = await LocalAuthCore.openWith(pg, { read: async () => key, write: async (k) => void (key = k) }, "climbos-local");
  const schema = await loadSchema(pg.db);
  gateway = createGateway({ pg, auth, storage: new MemoryObjectStore("secret"), schema: () => schema, publishableKey: "pk", secretKey: "sk" });
  a = await auth.ensureUser("a@example.com", "A");
  b = await auth.ensureUser("b@example.com", "B");
}, 120_000);

afterAll(async () => {
  await pg.close();
});

describe("the database's settings", () => {
  it("keeps a small buffer pool (PGlite's memory never shrinks)", async () => {
    const r = await pg.db.query<{ shared_buffers: string }>("show shared_buffers");
    expect(r.rows[0]!.shared_buffers).toBe("32MB");
  });
});

describe("supabase-js on the in-process gateway", () => {
  it("runs .rpc(), .from() and inserts as the caller, with row-level security", async () => {
    const asA = createLocalClient(gateway, personCaller(a));
    const asB = createLocalClient(gateway, personCaller(b));
    const created = await asA.rpc("create_workspace", { ws_name: "Formkit", ws_slug: "formkit" });
    expect(created.error).toBeNull();
    const workspaceId = created.data as string;

    const mine = await asA.from("workspaces").select("id, name").eq("id", workspaceId);
    expect(mine.error).toBeNull();
    expect(mine.data).toEqual([{ id: workspaceId, name: "Formkit" }]);
    // B isn't a member: row-level security hides it.
    expect((await asB.from("workspaces").select("id").eq("id", workspaceId)).data).toEqual([]);

    const company = await asA.from("companies").insert({ workspace_id: workspaceId, name: "Acme" }).select("id, name").single();
    expect(company.error).toBeNull();
    expect(company.data).toMatchObject({ name: "Acme" });
    const denied = await asB.from("companies").insert({ workspace_id: workspaceId, name: "Intruder" });
    expect(denied.error?.code).toBe("42501");
    const counted = await asA.from("companies").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId);
    expect(counted.count).toBe(1);

    // The service role sees everything.
    const all = await createLocalClient(gateway, serviceCaller).from("workspaces").select("id");
    expect(all.data?.length).toBeGreaterThanOrEqual(1);
  });

  it("looks up the caller on every call (signing out takes effect at once)", async () => {
    let who: { id: string; email: string } | null = a;
    const client = createLocalClient(gateway, () => (who ? personCaller(who) : { role: "anon", claims: { role: "anon" } }));
    expect((await client.from("workspaces").select("id")).data?.length).toBe(1);
    who = null;
    // Anonymous callers get nothing (here the table refuses them outright).
    expect((await client.from("workspaces").select("id")).data ?? []).toEqual([]);
  });

  it("stores, signs and reads files", async () => {
    const client = createLocalClient(gateway, personCaller(a));
    const up = await client.storage.from("exports").upload("a/report.csv", new Blob(["id,name\n1,Acme\n"], { type: "text/csv" }));
    expect(up.error).toBeNull();
    const down = await client.storage.from("exports").download("a/report.csv");
    expect(await down.data?.text()).toBe("id,name\n1,Acme\n");
    const listed = await client.storage.from("exports").list("a");
    expect(listed.data?.map((f) => f.name)).toEqual(["report.csv"]);
    const signed = await client.storage.from("exports").createSignedUrl("a/report.csv", 60);
    expect(signed.data?.signedUrl).toMatch(/\/object\/sign\/exports\/a\/report\.csv\?token=/);
    const anon = createLocalClient(gateway, { role: "anon", claims: { role: "anon" } });
    expect((await anon.storage.from("exports").download("a/report.csv")).error).not.toBeNull();
  });

  it("refuses addresses other than the local one", async () => {
    const client = createLocalClient(gateway, serviceCaller);
    const res = await client.functions.invoke("anything").catch((e: unknown) => ({ error: e }));
    expect(res.error).toBeTruthy();
  });
});
