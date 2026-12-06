// The deal timeline (G30): the emails and replies with the deal's person and company, plus what was logged on them,
// without what the deal already shows or the same email twice.
import { describe, expect, it } from "vitest";
import { mergeDealConversation } from "./deal-history";
import type { ActivityRow, PersonReply, SentEmail } from "./person-history";

const act = (id: number, kind: string, extra: Partial<ActivityRow & { deal_id: string | null }> = {}): ActivityRow & { deal_id?: string | null } => ({
  id,
  kind,
  title: kind,
  details: null,
  actor_id: null,
  created_at: `2026-12-0${id}T10:00:00Z`,
  ...extra,
});

const sent: SentEmail = { id: "m1", at: "2026-12-02T09:00:00Z", subject: "Quick question", status: "sent", kind: "first", step: 0, to: "bob@smile.test", openedAt: null, clickedAt: null, bounced: false, threadId: "t1", itemId: "i1", batchId: "b1" };
const reply: PersonReply = { id: "m2", at: "2026-12-03T09:00:00Z", kind: "reply", subject: "Re: Quick question", text: "Sounds good", from: "bob@smile.test", threadId: "t1", itemId: "i1", batchId: "b1" };

describe("mergeDealConversation", () => {
  it("adds emails, replies, calls and notes on the person or company", () => {
    const got = mergeDealConversation({ dealActivityIds: new Set(), activities: [act(1, "call"), act(2, "note"), act(3, "outreach.bounced")], sent: [sent], replies: [reply] });
    expect(got.activities.map((a) => a.id)).toEqual([1, 2, 3]);
    expect(got.emails.map((e) => [e.type, e.key])).toEqual([
      ["sent", "sm1"],
      ["reply", "rm2"],
    ]);
  });

  it("leaves out what the deal shows, other deals' lines, edits and enrichment, and repeats", () => {
    const got = mergeDealConversation({
      dealActivityIds: new Set([1]),
      activities: [act(1, "note"), act(2, "deal.stage", { deal_id: "other" }), act(3, "person.edited"), act(4, "lead.status"), act(5, "meeting"), act(5, "meeting")],
      sent: [],
      replies: [],
    });
    expect(got.activities.map((a) => a.id)).toEqual([5]);
  });

  it("shows an email once: the stored message, not also its 'emailed' line", () => {
    const got = mergeDealConversation({
      dealActivityIds: new Set(),
      activities: [act(1, "outreach.emailed", { details: { item_id: "i1" } }), act(2, "outreach.replied", { details: { item_id: "i1" } }), act(3, "outreach.emailed", { details: { item_id: "old" } })],
      sent: [sent],
      replies: [reply],
    });
    expect(got.activities.map((a) => a.id)).toEqual([3]);
    expect(got.emails).toHaveLength(2);
  });
});
