import Link from "next/link";
import { isNetwork, RULES } from "@climbos/social";
import { Banner, Pill, Section } from "@/components/ui";
import { IconArrowUpRight } from "@/components/icons";
import { myTimeZone } from "@/lib/me";
import { createClient } from "@/lib/supabase/server";

type Attempt = {
  network: string;
  status: "published" | "failed" | "skipped";
  platform_url: string | null;
  error: string | null;
  attempt_count: number;
  attempted_at: string;
};

const STATE_NOTE: Record<string, { tone: "good" | "warn" | "bad" | "info"; text: string }> = {
  retrying: { tone: "warn", text: "Some channels failed. climbOS tries again a few times, waiting longer each time." },
  partial: { tone: "warn", text: "Posted to some channels only. The others failed after several tries." },
  failed: { tone: "bad", text: "Couldn't post to any channel. Check the connections, then unschedule and ask for approval again." },
  dry_run: { tone: "info", text: "Nothing was sent: no account is connected for these channels." },
};

/** In the viewer's time zone when they've set one (Settings › Your profile), else UTC, said so. */
const when = (iso: string, tz: string | undefined) =>
  new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: tz ?? "UTC" }) + (tz ? "" : " UTC");

/** Per-network publishing status and links for a social post. */
export async function PublishStatus({ slug, itemId, workspaceId, channels, publishState }: { slug: string; itemId: string; workspaceId: string; channels: string[]; publishState: string | null }) {
  const [supabase, tz] = await Promise.all([createClient(), myTimeZone()]);
  const { data } = await supabase
    .from("post_attempts")
    .select("network, status, platform_url, error, attempt_count, attempted_at")
    .eq("content_id", itemId)
    .eq("workspace_id", workspaceId);
  const attempts = new Map(((data ?? []) as Attempt[]).map((a) => [a.network, a]));
  if (!attempts.size && !publishState) return null;
  const note = publishState ? STATE_NOTE[publishState] : undefined;

  return (
    <Section
      card
      title="Publishing"
      actions={
        <Link href={`/app/${slug}/calendar/connections`} className="text-meta text-fg-2 hover:text-fg hover:underline">
          Social accounts
        </Link>
      }
    >
      {note ? <Banner tone={note.tone}>{note.text}</Banner> : null}
      <ul className="flex flex-col divide-y divide-line">
        {channels.map((c) => {
          const a = attempts.get(c);
          const label = isNetwork(c) ? RULES[c].label : c;
          return (
            <li key={c} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="flex items-center gap-2">
                <span className="text-ui font-medium text-fg">{label}</span>
                {!a ? (
                  <Pill tone="neutral">Waiting</Pill>
                ) : a.status === "published" ? (
                  <Pill tone="good">Posted</Pill>
                ) : a.status === "skipped" ? (
                  <Pill tone="neutral">Skipped</Pill>
                ) : (
                  <Pill tone="bad">Failed</Pill>
                )}
              </span>
              <span className="flex items-center gap-3 text-meta text-fg-2">
                {a ? <span className="tnum">{when(a.attempted_at, tz)}{a.attempt_count > 1 ? `, ${a.attempt_count} tries` : ""}</span> : null}
                {a?.platform_url ? (
                  <a href={a.platform_url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-0.5 text-fg-2 hover:text-fg">
                    View post <IconArrowUpRight />
                  </a>
                ) : null}
              </span>
              {a && a.status !== "published" && a.error ? (
                <p className="w-full text-meta text-fg-2">{a.error === "not connected" ? `No ${label} account is connected.` : a.error}</p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
