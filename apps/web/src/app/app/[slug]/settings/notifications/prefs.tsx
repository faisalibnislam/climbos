"use client";

import { useState } from "react";
import { setNotificationPref } from "@/app/user-settings-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { Switch } from "@/components/ui";
import { Card } from "@/components/ui";
import { Tag } from "../section";
import { NOTIFICATION_CATEGORIES, prefFor, type NotificationCategory, type NotificationChannel, type NotificationPrefs } from "@/lib/user-settings";

/** One row per kind of event, with an email and a push switch. Each switch saves on its own. The Mac app has no
 *  browser push (`push={false}`): only the email switch shows there. */
export function NotificationPrefsTable({ initial, push = true }: { initial: NotificationPrefs; push?: boolean }) {
  const cols = push ? "grid-cols-[1fr_auto_auto]" : "grid-cols-[1fr_auto]";
  return (
    <Card className="overflow-hidden">
      <div className={`grid ${cols} items-center gap-x-6 border-b border-line bg-surface-2 px-5 py-2 text-xs font-medium text-fg-2`}>
        <span>Tell me about</span>
        <span className="w-12 text-center">Email</span>
        {push ? <span className="w-12 text-center">Push</span> : null}
      </div>
      <ul>
        {NOTIFICATION_CATEGORIES.map((c) => (
          <li key={c.id} className={`grid ${cols} items-center gap-x-6 border-b border-line px-5 pb-5 pt-3 last:border-0`}>
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 text-ui font-medium">
                {c.label} {c.soon ? <Tag>Coming soon</Tag> : null}
              </p>
              <p className="text-xs text-fg-2">{c.hint}</p>
            </div>
            <PrefSwitch category={c.id} channel="email" label={`${c.label} by email`} initial={prefFor(initial, c.id, "email")} />
            {push ? <PrefSwitch category={c.id} channel="push" label={`${c.label} by push`} initial={prefFor(initial, c.id, "push")} /> : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function PrefSwitch({ category, channel, label, initial }: { category: NotificationCategory; channel: NotificationChannel; label: string; initial: boolean }) {
  const [on, setOn] = useState(initial);
  const auto = useAutosave<boolean>({ initial, save: (v) => setNotificationPref(category, channel, v) });
  return (
    <div className="relative flex w-12 flex-col items-center">
      <Switch
        checked={on}
        aria-label={label}
        onCheckedChange={(v) => {
          setOn(v);
          void auto.commit(v);
        }}
      />
      {/* Under the switch, so the columns stay put. */}
      <span className="absolute top-full mt-0.5 whitespace-nowrap">
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </span>
    </div>
  );
}
