// A new campaign draft (People › Add to campaign › New campaign, and the assistant's create_campaign_draft) shows in
// the campaign pickers at once (docs/action-results.md). Before, only adding people refreshed the page, so when that
// failed the draft stayed invisible and "New campaign" again made a duplicate.
import { beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => vi.fn());
const rpc = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ refresh, revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
// A draft campaign (a running one would send added people for approval, G7).
const from = () => {
  const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { status: "draft", settings: {}, revision: null }, error: null }) };
  return q;
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc, from }) }));
vi.mock("@/lib/workspaces", () => ({ workspaceBySlug: async (slug: string) => ({ id: "ws-1", slug, role: slug === "viewer-ws" ? "viewer" : "editor" }) }));

import { addPeople, archiveCampaign, createCampaignDraft, deleteCampaignDraft, duplicateCampaign } from "./outreach-campaign-actions";

beforeEach(() => {
  refresh.mockReset();
  rpc.mockReset();
});

describe("createCampaignDraft", () => {
  it("refreshes the page once the draft exists", async () => {
    rpc.mockResolvedValue({ data: "11111111-1111-4111-8111-111111111111", error: null });
    expect(await createCampaignDraft("acme", "Spring outreach")).toEqual({ id: "11111111-1111-4111-8111-111111111111" });
    expect(rpc).toHaveBeenCalledWith("create_outreach_campaign", { ws: "ws-1", name_in: "Spring outreach" });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("changes nothing on screen when it wasn't made", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "nope" } });
    expect(await createCampaignDraft("acme", "x")).toHaveProperty("error");
    expect(await createCampaignDraft("viewer-ws", "x")).toEqual({ error: "Only people on the team can change outreach." });
    expect(refresh).not.toHaveBeenCalled();
  });
});

const ID = "22222222-2222-4222-8222-222222222222";

describe("addPeople", () => {
  const form = () => {
    const fd = new FormData();
    fd.set("slug", "acme");
    fd.set("batch_id", ID);
    fd.set("list_id", ID);
    return fd;
  };

  it("says when people were left out because their company is removed", async () => {
    rpc.mockResolvedValue({ data: { added: 0, skipped: 2, company_removed: 2 }, error: null });
    expect((await addPeople(undefined, form()))?.error).toMatch(/2 are at a removed company\.$/);
    rpc.mockResolvedValue({ data: { added: 3, skipped: 1, company_removed: 1 }, error: null });
    expect((await addPeople(undefined, form()))?.ok).toBe("Added 3 people; 1 left out (no usable work email, do-not-contact, removed company, Not a fit, or in another campaign lately).");
  });

  it("says when people were left out because they're marked Not a fit", async () => {
    rpc.mockResolvedValue({ data: { added: 0, skipped: 3, not_a_fit: 2 }, error: null });
    expect((await addPeople(undefined, form()))?.error).toMatch(/2 are marked Not a fit\.$/);
    rpc.mockResolvedValue({ data: { added: 1, skipped: 1, not_a_fit: 1 }, error: null });
    expect((await addPeople(undefined, form()))?.ok).toMatch(/ 1 marked Not a fit\.$/);
  });
});

describe("campaign row actions", () => {
  it("duplicates, archives and deletes a draft through the database's own checks", async () => {
    rpc.mockResolvedValueOnce({ data: "33333333-3333-4333-8333-333333333333", error: null });
    expect(await duplicateCampaign("acme", ID)).toEqual({ id: "33333333-3333-4333-8333-333333333333" });
    expect(rpc).toHaveBeenLastCalledWith("duplicate_outreach_campaign", { b: ID });

    rpc.mockResolvedValueOnce({ data: { paused: true }, error: null });
    expect(await archiveCampaign("acme", ID, true)).toEqual({ ok: true, paused: true });
    expect(rpc).toHaveBeenLastCalledWith("set_outreach_campaign_archived", { b: ID, archived: true });

    rpc.mockResolvedValueOnce({ data: null, error: { message: "Only a draft that never sent can be deleted. Archive this campaign instead.", code: "55000" } });
    expect(await deleteCampaignDraft("acme", ID)).toHaveProperty("error");
    expect(refresh).toHaveBeenCalledTimes(2);

    expect(await duplicateCampaign("viewer-ws", ID)).toEqual({ error: "Only people on the team can change outreach." });
    expect(await archiveCampaign("acme", "not-an-id", true)).toEqual({ error: "Campaign not found." });
  });
});
