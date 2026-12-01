"use client";

// Leads › Scoring › Monitoring and alerts › Google Alerts feeds (1.1.02): the team's own
// Google Alerts, delivered as RSS, read by the daily news watch and matched to companies as
// news. One link per line; saves itself. Only the Owner and Admins change them.

import { useState } from "react";
import { cleanAlertFeeds, MAX_ALERT_FEEDS } from "@climbos/leads/intel";
import { saveAlertFeeds } from "@/app/intel-actions";
import { AutoFieldFrame, useAutosave } from "@/components/autosave";
import { textareaClass } from "@/components/ui/styles";

const lines = (s: string) =>
  s
    .split(/[\n,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);

export function AlertFeedsForm({ slug, canAdmin, initial }: { slug: string; canAdmin: boolean; initial: string[] }) {
  const [text, setText] = useState(initial.join("\n"));
  const auto = useAutosave<string[]>({
    initial,
    save: (feeds) => saveAlertFeeds(slug, feeds),
    validate: (feeds) => {
      const { rejected, feeds: ok } = cleanAlertFeeds(feeds);
      if (rejected.length) return `Not a Google Alerts feed: ${rejected[0]}`;
      if (ok.length < feeds.length && feeds.length > MAX_ALERT_FEEDS) return `Use at most ${MAX_ALERT_FEEDS} feeds.`;
      return null;
    },
    delay: 800,
  });
  return (
    <AutoFieldFrame
      label="Google Alerts feeds"
      htmlFor="alert-feeds"
      hint="In Google Alerts, open Show options, set Deliver to RSS feed, then paste the feed link here (one per line)."
      state={auto.state}
      onRetry={() => void auto.retry()}
    >
      <textarea
        id="alert-feeds"
        className={textareaClass}
        rows={3}
        value={text}
        disabled={!canAdmin}
        placeholder="https://www.google.com/alerts/feeds/…"
        onChange={(e) => {
          setText(e.target.value);
          auto.change(lines(e.target.value));
        }}
        onBlur={() => void auto.flush()}
      />
    </AutoFieldFrame>
  );
}
