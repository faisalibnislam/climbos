// Owner, lead status and tags: what each action sends the database (ticked rows or every row the filters match),
// and what it says back. The address filters (?owner=, ?status=, ?tags=, ?tag_mode=) reach the lists' queries.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Reply = { data: unknown; error: { code?: string; message?: string } | null };
const rpc = vi.hoisted(() => vi.fn(async (): Promise<Reply> => ({ data: null, error: null })));
const ws = vi.hoisted(() => ({ value: { id: "ws-1", slug: "acme", role: "editor" } as { id: string; slug: string; role: string } | null }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("@/lib/workspaces", () => ({ workspaceBySlug: async () => ws.value }));
vi.mock("next/cache", () => ({ refresh }));

const { createTag, deleteTag, setLeadStatus, setOwner, tagRecords, updateTag } = await import("./lead-marks-actions");
const { marksFilter, ownerName, ownerText, readOwner, readStatuses, readTags, statusText, tagsText } = await import("@/lib/lead-marks");
const { peopleFilter, readCompanyFilters, sqlFilter } = await import("@/lib/leads-filters");

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const U = "33333333-3333-4333-8333-333333333333";
const T1 = "44444444-4444-4444-8444-444444444444";
const T2 = "55555555-5555-4555-8555-555555555555";

beforeEach(() => {
  rpc.mockReset();
  rpc.mockResolvedValue({ data: null, error: null });
  refresh.mockClear();
  ws.value = { id: "ws-1", slug: "acme", role: "editor" };
});

describe("setOwner", () => {
  it("gives the ticked rows an owner", async () => {
    rpc.mockResolvedValueOnce({ data: { changed: 2, total: 2 }, error: null });
    const r = await setOwner("acme", { kind: "company", ids: [A, B, A, "nope"] }, U, "Grace");
    expect(rpc).toHaveBeenCalledWith("set_record_owner", { ws: "ws-1", kind: "company", owner_in: U, ids: [A, B], f: null, q: null, match_all: false });
    expect(r).toEqual({ ok: "Assigned 2 companies to Grace", changed: 2, total: 2 });
    expect(refresh).toHaveBeenCalled();
  });

  it("works out every person the search and filters match in the database", async () => {
    rpc.mockResolvedValueOnce({ data: { changed: 240, total: 240 }, error: null });
    const r = await setOwner("acme", { kind: "person", query: `q=cto&status=new,contacted&tags=${T1}` }, null);
    expect(rpc).toHaveBeenCalledWith("set_record_owner", {
      ws: "ws-1",
      kind: "person",
      owner_in: null,
      ids: null,
      f: expect.objectContaining({ status: "new,contacted", tags: T1 }),
      q: "cto",
      match_all: true,
    });
    expect(r.ok).toBe("Owner removed from 240 people");
  });

  it("says one record's owner plainly, and needs a teammate and the team", async () => {
    rpc.mockResolvedValueOnce({ data: { changed: 1, total: 1 }, error: null });
    expect((await setOwner("acme", { kind: "thread", ids: [A] }, U, "you")).ok).toBe("Owner: you");
    rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "The owner must be on the team." } });
    expect((await setOwner("acme", { kind: "deal", ids: [A] }, U)).error).toBe("The owner must be someone on the team.");
    expect((await setOwner("acme", { kind: "deal", ids: [A] }, "bob")).error).toBe("Pick someone on the team.");
    expect((await setOwner("acme", { kind: "deal", ids: [] }, U)).error).toBe("Pick what to change first.");
    ws.value = { id: "ws-1", slug: "acme", role: "viewer" };
    expect((await setOwner("acme", { kind: "deal", ids: [A] }, U)).error).toMatch(/Only people on the team/);
  });
});

describe("setLeadStatus", () => {
  it("sets the status by hand on every company the filters match", async () => {
    rpc.mockResolvedValueOnce({ data: { changed: 3, total: 3 }, error: null });
    const r = await setLeadStatus("acme", { kind: "company", query: "owner=me" }, "not_a_fit");
    expect(rpc).toHaveBeenCalledWith("set_lead_status", { ws: "ws-1", kind: "company", status_in: "not_a_fit", ids: null, f: expect.objectContaining({ owner: "me" }), q: null, match_all: true });
    expect(r.ok).toBe("3 companies set to Not a fit");
  });

  it("is for companies and people, with a known status", async () => {
    expect((await setLeadStatus("acme", { kind: "deal", ids: [A] }, "new")).error).toBe("Lead status is for companies and people.");
    expect((await setLeadStatus("acme", { kind: "person", ids: [A] }, "hot")).error).toBe("Pick a lead status.");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("tags", () => {
  it("tags and untags records", async () => {
    rpc.mockResolvedValueOnce({ data: { changed: 1, total: 1 }, error: null });
    expect((await tagRecords("acme", { kind: "person", ids: [A] }, [T1], true, "Hot")).ok).toBe('Tagged 1 person "Hot"');
    expect(rpc).toHaveBeenCalledWith("tag_records", { ws: "ws-1", kind: "person", tag_ids: [T1], add_in: true, ids: [A], f: null, q: null, match_all: false });
    rpc.mockResolvedValueOnce({ data: { changed: 2, total: 2 }, error: null });
    expect((await tagRecords("acme", { kind: "company", ids: [A, B] }, [T1], false)).ok).toBe("Took the tag off 2 companies");
    expect((await tagRecords("acme", { kind: "deal", ids: [A] }, [T1], true)).error).toBe("Tags are for companies and people.");
  });

  it("creates, renames, recolours and deletes a tag (to the Trash, with Undo)", async () => {
    rpc.mockResolvedValueOnce({ data: { id: T1, name: "Trade show", color: "orange" }, error: null });
    expect(await createTag("acme", "  Trade   show ", "orange")).toEqual({ tag: { id: T1, name: "Trade show", color: "orange" } });
    expect(rpc).toHaveBeenLastCalledWith("create_tag", { ws: "ws-1", name_in: "Trade show", color_in: "orange" });
    expect((await createTag("acme", "x".repeat(41))).error).toBe("A tag is at most 40 characters.");

    rpc.mockResolvedValueOnce({ data: null, error: { code: "23505" } });
    expect((await updateTag("acme", T1, { name: "Hot" })).error).toBe("There's already a tag called Hot.");
    rpc.mockResolvedValueOnce({ data: { id: T1, name: "Hot", color: "purple" }, error: null });
    expect((await updateTag("acme", T1, { color: "red" })).tag?.color).toBe("neutral");
    expect(rpc).toHaveBeenLastCalledWith("update_tag", { tag: T1, name_in: null, color_in: "red" });

    rpc.mockResolvedValueOnce({ data: [{ trashed: 1, item: "item-1" }], error: null });
    expect(await deleteTag("acme", T1)).toEqual({ undo: "item-1" });
    expect(rpc).toHaveBeenLastCalledWith("trash_put", { ws: "ws-1", kind: "tag", ids: [T1] });
  });
});

describe("address filters", () => {
  it("reads owner, statuses and tags, dropping anything unknown", () => {
    const sp = new URLSearchParams(`owner=me&status=replied,bogus,replied&tags=${T1},nope,${T2}&tag_mode=all`);
    expect(readOwner(sp)).toBe("me");
    expect(readOwner(new URLSearchParams("owner=bob"))).toBeNull();
    expect(readStatuses(sp)).toEqual(["replied"]);
    expect(readTags(sp)).toEqual({ ids: [T1, T2], all: true });
    expect(marksFilter(sp)).toEqual({ owner: "me", status: "replied", tags: `${T1},${T2}`, tag_mode: "all" });
    expect(marksFilter(new URLSearchParams(`tags=${T1}`))).toEqual({ tags: T1 });
  });

  it("reaches the Companies and People queries", () => {
    const sp = new URLSearchParams(`owner=none&status=new&tags=${T1}`);
    expect(readCompanyFilters(sp)).toMatchObject({ owner: "none", status: "new", tags: T1 });
    expect(sqlFilter(sp)).toMatchObject({ owner: "none", status: "new", tags: T1 });
    expect(peopleFilter(sp).f).toMatchObject({ owner: "none", status: "new", tags: T1 });
  });

  it("names the chips and owners", () => {
    const members = new Map([[U, "Grace"]]);
    expect(ownerText("me", members)).toBe("Owner: me");
    expect(ownerText("none", members)).toBe("No owner");
    expect(ownerText(U, members)).toBe("Owner: Grace");
    expect(statusText("meeting,customer")).toBe("Status: Meeting booked or Customer");
    expect(tagsText([T1, T2], true, new Map([[T1, "Hot"]]))).toBe("Tagged Hot and a deleted tag");
    const ctx = { me: U, members: [{ id: U, name: "Grace" }, { id: A, name: "Ada" }] };
    expect(ownerName(ctx, U)).toBe("You");
    expect(ownerName(ctx, A)).toBe("Ada");
    expect(ownerName(ctx, B)).toBe("Someone who left");
    expect(ownerName(ctx, null)).toBeNull();
  });
});
