"use client";

import { useState } from "react";
import { setMyAlertPrefs } from "@/app/user-settings-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { Card } from "@/components/ui";
import { Button } from "@/components/ui";
import { Switch } from "@/components/ui/choices";
import { Select } from "@/components/ui/select";
import { alertsMuted, type AlertPrefs } from "@/lib/user-settings";

type Channel = "in_app" | "mac" | "digest";

const CHANNELS: { id: Channel; label: string; hint: string; macOnly?: boolean }[] = [
  { id: "in_app", label: "In the app", hint: "Alerts on the bell, of the types you keep on below." },
  { id: "mac", label: "Mac notifications", hint: "High and Very High alerts, grouped when many arrive; a click opens the page.", macOnly: true },
  { id: "digest", label: "Daily email digest", hint: "One email a day with the alerts since the last one; none when there's nothing new." },
];

const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, "0")}:00` }));
const MUTE_FOR = [
  { value: "1", label: "Mute for a day" },
  { value: "7", label: "Mute for a week" },
  { value: "30", label: "Mute for a month" },
];

/** Alerts (buying signals, intent, tenders, score jumps): where they reach you, the digest hour, and a mute. Each control saves on its own. */
export function AlertPrefsCard({ initial, desktop }: { initial: AlertPrefs; desktop: boolean }) {
  const [muteUntil, setMuteUntil] = useState(initial.mute_until);
  const muted = alertsMuted({ ...initial, mute_until: muteUntil });
  const [hourValue, setHourValue] = useState(initial.digest_hour);
  // The assistant's "set my alerts" changes the stored values: show them.
  const mute = useAutosave<string | null>({ initial: initial.mute_until, save: (v) => setMyAlertPrefs({ mute_until: v }), delay: 0, onExternalChange: setMuteUntil });
  const hour = useAutosave<number>({ initial: initial.digest_hour, save: (v) => setMyAlertPrefs({ digest_hour: v }), delay: 0, onExternalChange: setHourValue });
  return (
    <Card className="overflow-hidden">
      <div className="border-b border-line bg-surface-2 px-5 py-2 text-xs font-medium text-fg-2">Alerts</div>
      <ul>
        {CHANNELS.filter((c) => desktop || !c.macOnly).map((c) => (
          <li key={c.id} className="grid grid-cols-[1fr_auto] items-center gap-x-6 border-b border-line px-5 pb-5 pt-3">
            <div className="min-w-0">
              <p className="text-ui font-medium">{c.label}</p>
              <p className="text-xs text-fg-2">{c.hint}</p>
            </div>
            <ChannelSwitch channel={c.id} label={`Alerts: ${c.label}`} initial={initial[c.id]} />
          </li>
        ))}
        <li className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
          <div className="min-w-0">
            <p className="text-ui font-medium">Digest time</p>
            <p className="text-xs text-fg-2">In your time zone.</p>
          </div>
          <span className="flex items-center gap-2">
            <Select
              aria-label="Digest time"
              size="sm"
              options={HOURS}
              value={String(hourValue)}
              onValueChange={(v) => {
                const n = Number(v);
                setHourValue(n);
                void hour.commit(n);
              }}
            />
            <SaveStatus state={hour.state} onRetry={() => void hour.retry()} />
          </span>
        </li>
        <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
          <div className="min-w-0">
            <p className="text-ui font-medium">Mute</p>
            <p className="text-xs text-fg-2">{muted ? `Muted until ${new Date(muteUntil!).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}. The bell still shows alerts.` : "Pause Mac notifications and the digest for a while."}</p>
          </div>
          <span className="flex items-center gap-2">
            {muted ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setMuteUntil(null);
                  void mute.commit(null);
                }}
              >
                Unmute
              </Button>
            ) : (
              <Select
                aria-label="Mute alerts"
                size="sm"
                placeholder="Mute…"
                options={MUTE_FOR}
                value=""
                onValueChange={(v) => {
                  const until = new Date(Date.now() + Number(v) * 86_400_000).toISOString();
                  setMuteUntil(until);
                  void mute.commit(until);
                }}
              />
            )}
            <SaveStatus state={mute.state} onRetry={() => void mute.retry()} />
          </span>
        </li>
      </ul>
    </Card>
  );
}

function ChannelSwitch({ channel, label, initial }: { channel: Channel; label: string; initial: boolean }) {
  const [on, setOn] = useState(initial);
  const auto = useAutosave<boolean>({ initial, save: (v) => setMyAlertPrefs({ [channel]: v }), onExternalChange: setOn });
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
      <span className="absolute top-full mt-0.5 whitespace-nowrap">
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </span>
    </div>
  );
}
