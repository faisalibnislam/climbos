// A new campaign draft (People › Add to campaign › New campaign, and the assistant's create_campaign_draft) shows in
// the campaign pickers at once (docs/action-results.md). Before, only adding people refreshed the page, so when that
// failed the draft stayed invisible and "New campaign" again made a duplicate.
import { beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => vi.fn());
const rpc = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ refresh, revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("@/lib/workspaces", () => ({ workspaceBySlug: async (slug: string) => ({ id: "ws-1", slug, role: slug === "viewer-ws" ? "viewer" : "editor" }) }));

import { createCampaignDraft } from "./outreach-campaign-actions";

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
    expect(await createCampaignDraft("viewer-ws", "x")).toEqual({ error: "Viewers can't change outreach. Ask an owner or editor." });
    expect(refresh).not.toHaveBeenCalled();
  });
});
