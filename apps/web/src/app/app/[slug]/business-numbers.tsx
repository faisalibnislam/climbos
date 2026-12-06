import { Stat } from "@/components/ui";
import { IconCalendar, IconChat, IconDeal, IconSend, IconTrend } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { pipelineNumbers, windowStart, type MoneyLine, type Total } from "./business-numbers-math";

/** The window the activity numbers count (pipeline value is what's open now). */
export const NUMBERS_DAYS = 30;

const count = (n: number) => n.toLocaleString("en-GB");
const more = (m: MoneyLine | null) => (m && m.others ? ` + ${m.others} more ${m.others === 1 ? "currency" : "currencies"}` : "");

/**
 * Overview's business numbers (docs/gaps-2026-12.md G31): open pipeline value, and emails sent, replies, meetings
 * booked and deals won in the last 30 days. Every number is counted from the stored tables and links to the page that
 * shows where it comes from. A number that couldn't be read says so; with nothing to count yet the row isn't shown.
 */
export async function BusinessNumbers({ slug, workspaceId }: { slug: string; workspaceId: string }) {
  const supabase = await createClient();
  const since = windowStart(NUMBERS_DAYS);
  const [totalsRes, sentRes, repliesRes, meetingsRes] = await Promise.all([
    supabase.rpc("pipeline_totals", { ws: workspaceId, closed_days: NUMBERS_DAYS, owner_f: null }),
    supabase
      .from("outreach_messages")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId)
      .eq("direction", "out")
      .eq("status", "sent")
      .in("kind", ["campaign", "subsequence", "reply"])
      .gte("sent_at", since),
    supabase.from("outreach_messages").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("direction", "in").eq("kind", "reply").gte("created_at", since),
    supabase.from("outreach_threads").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("label", "meeting_booked").gte("label_at", since),
  ]);
  const p = totalsRes.error ? null : pipelineNumbers((totalsRes.data ?? []) as Total[]);
  const sent = sentRes.error ? null : (sentRes.count ?? 0);
  const replies = repliesRes.error ? null : (repliesRes.count ?? 0);
  const meetings = meetingsRes.error ? null : (meetingsRes.count ?? 0);
  const anything = (p && (p.openDeals || p.wonDeals)) || sent || replies || meetings;
  if (!anything) return null;
  const na = <span className="text-ui font-normal text-fg-2">Couldn&apos;t load</span>;
  const sub = (text: string) => <span className="flex h-full items-end text-meta text-fg-2">{text}</span>;
  const days = `Last ${NUMBERS_DAYS} days`;
  return (
    <section aria-label="Business numbers" className="grid grid-cols-2 gap-3 lg:grid-cols-5 [&>*:last-child]:col-span-2 lg:[&>*:last-child]:col-span-1">
      <Stat
        label="Open pipeline"
        icon={<IconTrend />}
        value={p ? (p.open?.text ?? "None") : na}
        href={`/app/${slug}/leads/pipeline`}
        sparkline={p ? sub(`${count(p.openDeals)} open ${p.openDeals === 1 ? "deal" : "deals"}${more(p.open)}`) : undefined}
      />
      <Stat label="Emails sent" icon={<IconSend />} value={sent === null ? na : count(sent)} href={`/app/${slug}/outreach/campaigns`} sparkline={sub(days)} />
      <Stat
        label="Replies"
        icon={<IconChat />}
        value={replies === null ? na : count(replies)}
        href={`/app/${slug}/outreach/unibox`}
        sparkline={sub(sent && replies !== null ? `${Math.round((replies / sent) * 1000) / 10}% of emails sent` : days)}
      />
      <Stat label="Meetings booked" icon={<IconCalendar />} value={meetings === null ? na : count(meetings)} href={`/app/${slug}/outreach/unibox?label=meeting_booked`} sparkline={sub(days)} />
      <Stat
        label="Deals won"
        icon={<IconDeal />}
        value={p ? count(p.wonDeals) : na}
        href={`/app/${slug}/leads/pipeline?stage=won`}
        sparkline={sub(p?.won ? `${p.won.text}${more(p.won)} · ${days.toLowerCase()}` : days)}
      />
    </section>
  );
}
