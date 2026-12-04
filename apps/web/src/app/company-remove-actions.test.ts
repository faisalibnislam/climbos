// Remove from Companies, Remove from list, Restore and Undo: what each sends the database, and what it says back.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Reply = { data: unknown; error: { code?: string; message?: string } | null };
const rpc = vi.hoisted(() => vi.fn(async (): Promise<Reply> => ({ data: null, error: null })));
const ws = vi.hoisted(() => ({ value: { id: "ws-1", slug: "acme", role: "editor" } as { id: string; slug: string; role: string } | null }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("@/lib/workspaces", () => ({ workspaceBySlug: async () => ws.value }));
vi.mock("next/cache", () => ({ refresh }));

const { removeFromCompanies, removeFromList, restoreToCompanies, undoRemoval } = await import("./company-remove-actions");

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const LIST = "33333333-3333-4333-8333-333333333333";
const BATCH = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  rpc.mockReset();
  rpc.mockResolvedValue({ data: null, error: null });
  refresh.mockClear();
  ws.value = { id: "ws-1", slug: "acme", role: "editor" };
});

describe("removeFromCompanies", () => {
  it("removes the ticked companies and hands back the batch for Undo", async () => {
    rpc.mockResolvedValueOnce({ data: [{ removed: 2, batch: BATCH }], error: null });
    const r = await removeFromCompanies("acme", { ids: [A, B, A, "not-an-id"] });
    expect(rpc).toHaveBeenCalledWith("remove_companies", { ws: "ws-1", ids: [A, B], f: null });
    expect(r).toEqual({ ok: "Removed 2 companies from Companies.", undo: BATCH, count: 2 });
    expect(refresh).toHaveBeenCalled();
  });

  it("removes every company the filters match (select all matching), worked out in the database", async () => {
    rpc.mockResolvedValueOnce({ data: [{ removed: 1234, batch: BATCH }], error: null });
    const r = await removeFromCompanies("acme", { query: `city=Leeds&list=${LIST}` });
    expect(rpc).toHaveBeenCalledWith("remove_companies", { ws: "ws-1", ids: null, f: expect.objectContaining({ city: "Leeds", saved_list: LIST }) });
    expect(r.ok).toBe("Removed 1,234 companies from Companies.");
  });

  it("needs something ticked, and a team member", async () => {
    expect(await removeFromCompanies("acme", { ids: [] })).toEqual({ error: "Tick the companies to remove first." });
    ws.value = { id: "ws-1", slug: "acme", role: "viewer" };
    expect((await removeFromCompanies("acme", { ids: [A] })).error).toMatch(/Only people on the team/);
    ws.value = null;
    expect((await removeFromCompanies("acme", { ids: [A] })).error).toBe("Workspace not found.");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("says so when nothing was left to remove, with no Undo", async () => {
    rpc.mockResolvedValueOnce({ data: [{ removed: 0, batch: null }], error: null });
    expect(await removeFromCompanies("acme", { ids: [A] })).toEqual({ ok: "Those were removed already.", count: 0 });
  });
});

describe("removeFromList", () => {
  it("takes the ticked companies out of the list, naming it", async () => {
    rpc.mockResolvedValueOnce({ data: [{ removed: 1, batch: BATCH, list_name: "Leeds dentists" }], error: null });
    const r = await removeFromList("acme", LIST, { ids: [A] });
    expect(rpc).toHaveBeenCalledWith("remove_from_list", { ws: "ws-1", list: LIST, ids: [A], f: null });
    expect(r).toEqual({ ok: 'Took 1 company out of "Leeds dentists".', undo: BATCH, count: 1 });
  });

  it("takes all matching out with the page's filters", async () => {
    rpc.mockResolvedValueOnce({ data: [{ removed: 3, batch: BATCH, list_name: "L" }], error: null });
    await removeFromList("acme", LIST, { query: `list=${LIST}&q=smile` });
    expect(rpc).toHaveBeenCalledWith("remove_from_list", { ws: "ws-1", list: LIST, ids: null, f: expect.objectContaining({ q: "smile", saved_list: LIST }) });
  });

  it("explains a saved filter and an unknown list", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "This list updates itself from its filters, so companies can't be taken out of it." } });
    expect((await removeFromList("acme", LIST, { ids: [A] })).error).toMatch(/updates itself/);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "P0002", message: "List not found." } });
    expect((await removeFromList("acme", LIST, { ids: [A] })).error).toBe("List not found.");
    expect((await removeFromList("acme", "bad", { ids: [A] })).error).toBe("List not found.");
  });
});

describe("restoreToCompanies", () => {
  it("restores the ticked companies, or every removed one matching (the Removed view's filters)", async () => {
    rpc.mockResolvedValueOnce({ data: 2, error: null });
    expect((await restoreToCompanies("acme", { ids: [A, B] })).ok).toBe("Restored 2 companies to Companies.");
    expect(rpc).toHaveBeenLastCalledWith("restore_companies", { ws: "ws-1", ids: [A, B], f: null });
    rpc.mockResolvedValueOnce({ data: 40, error: null });
    await restoreToCompanies("acme", { query: "list=removed&city=York" });
    expect(rpc).toHaveBeenLastCalledWith("restore_companies", { ws: "ws-1", ids: null, f: expect.objectContaining({ city: "York", removed: "only" }) });
  });
});

describe("undoRemoval", () => {
  it("puts back what the removal took out, once", async () => {
    rpc.mockResolvedValueOnce({ data: 2, error: null });
    expect(await undoRemoval("acme", BATCH)).toEqual({ ok: "Put back 2 companies.", count: 2 });
    expect(rpc).toHaveBeenCalledWith("undo_company_removal", { ws: "ws-1", batch: BATCH });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "P0002", message: "That can't be undone any more." } });
    expect((await undoRemoval("acme", BATCH)).error).toBe("That can't be undone any more.");
    expect((await undoRemoval("acme", "nope")).error).toBe("That can't be undone any more.");
  });
});
