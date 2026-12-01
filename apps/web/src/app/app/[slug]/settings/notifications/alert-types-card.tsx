"use client";

// Settings › Notifications › Alert types: which alert types reach this person on each channel (in the
// app, Mac notifications, the daily digest), within the types the workspace has on. Every box saves
// on its own. Nothing off (the default) means every type the workspace has on, as before.

import { useState } from "react";
import { ALERT_TYPE_HELP, ALERT_TYPE_LABEL, type AlertType } from "@climbos/leads/intel";
import { setMyAlertType } from "@/app/user-settings-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { Card } from "@/components/ui";
import { Checkbox } from "@/components/ui/choices";
import type { AlertChannel, AlertTypesOff } from "@/lib/user-settings";

const COLUMNS: { id: AlertChannel; label: string; macOnly?: boolean }[] = [
  { id: "in_app", label: "In the app" },
  { id: "mac", label: "Mac", macOnly: true },
  { id: "digest", label: "Digest" },
];

export function AlertTypesCard({ types, initial, channelsOn, desktop }: { types: { type: AlertType; on: boolean }[]; initial: AlertTypesOff; channelsOn: Record<AlertChannel, boolean>; desktop: boolean }) {
  const columns = COLUMNS.filter((c) => desktop || !c.macOnly);
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-line bg-surface-2 px-5 py-2 text-xs font-medium text-fg-2">
        <span>Alert types</span>
        <span className="hidden gap-6 sm:flex">
          {columns.map((c) => (
            <span key={c.id} className="w-16 text-center">
              {c.label}
            </span>
          ))}
        </span>
      </div>
      <ul>
        {types.map(({ type, on }) => (
          <li key={type} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line px-5 py-3 last:border-b-0">
            <div className="min-w-0 flex-1 basis-56">
              <p className="text-[13px] font-medium">{ALERT_TYPE_LABEL[type]}</p>
              <p className="truncate text-xs text-fg-2">{on ? ALERT_TYPE_HELP[type] : "Off for this workspace (Leads › Scoring › Monitoring and alerts)."}</p>
            </div>
            <span className="flex gap-6">
              {columns.map((c) => (
                <TypeBox key={c.id} channel={c.id} channelLabel={c.label} type={type} workspaceOn={on} channelOn={channelsOn[c.id]} initial={!initial[c.id].includes(type)} />
              ))}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function TypeBox({ channel, channelLabel, type, workspaceOn, channelOn, initial }: { channel: AlertChannel; channelLabel: string; type: AlertType; workspaceOn: boolean; channelOn: boolean; initial: boolean }) {
  const [checked, setChecked] = useState(initial);
  const auto = useAutosave<boolean>({ initial, save: (v) => setMyAlertType(channel, type, v), delay: 0 });
  const disabled = !workspaceOn || !channelOn;
  return (
    <span className="relative flex w-16 flex-col items-center">
      <Checkbox
        aria-label={`${ALERT_TYPE_LABEL[type]}: ${channelLabel}`}
        checked={workspaceOn && checked}
        disabled={disabled}
        onCheckedChange={(v: boolean) => {
          setChecked(v);
          void auto.commit(v);
        }}
      />
      <span className="absolute top-full mt-0.5 whitespace-nowrap">
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </span>
    </span>
  );
}
