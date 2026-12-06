"use client";

import { useState } from "react";
import { BUILT_IN_LABELS, settingsProblem, type CampaignSettings, type Subsequence } from "@climbos/outreach";
import { saveSettings } from "@/app/outreach-campaign-actions";
import { Button, Card, NumberInput, Select, Switch, textareaClass } from "@/components/ui";
import { SaveStatus, useAutosave } from "@/components/autosave";

type Flag = "stop_on_reply" | "stop_on_auto_reply" | "stop_company_on_reply" | "provider_matching" | "text_only" | "track_opens" | "track_clicks" | "allow_risky" | "allow_catch_all";

const DEFAULTS: Record<Flag, boolean> = {
  stop_on_reply: true,
  stop_on_auto_reply: false,
  stop_company_on_reply: true,
  provider_matching: true,
  text_only: true,
  track_opens: false,
  track_clicks: false,
  allow_risky: false,
  allow_catch_all: false,
};

const FLAGS: { key: Flag; label: string; description: string }[] = [
  { key: "stop_on_reply", label: "Stop when someone replies", description: "Their follow-ups stop as soon as a reply arrives." },
  { key: "stop_on_auto_reply", label: "Stop on automatic replies too", description: "Out-of-office replies usually don't count. Switch this on to stop for them as well." },
  { key: "stop_company_on_reply", label: "Stop the whole company when one person replies", description: "Nobody else at the same company gets more emails from your campaigns." },
  { key: "provider_matching", label: "Match providers", description: "Gmail mailboxes write to people on Google first, Outlook mailboxes to people on Microsoft. It helps emails land in the inbox." },
  { key: "text_only", label: "Plain text only", description: "Emails look like ones you typed yourself. Open tracking needs this off." },
  { key: "track_opens", label: "Track opens", description: "Adds a tiny image to each email, which needs it sent as HTML. It can lower inbox placement, so it's off by default." },
  { key: "track_clicks", label: "Track link clicks", description: "Links go through a short redirect so climbOS can count clicks." },
  { key: "allow_risky", label: "Send to risky addresses", description: "Addresses the check couldn't confirm, like throwaway or shared team inboxes. Invalid addresses are never emailed." },
  { key: "allow_catch_all", label: "Send to catch-all addresses", description: "The company's mail server accepts every address, so the person's mailbox can't be confirmed." },
];

const save = (slug: string, id: string) => async (patch: Parameters<typeof saveSettings>[2]) => {
  const r = await saveSettings(slug, id, patch);
  return r.ok ? ({ ok: true } as const) : { error: r.error };
};

function FlagRow({ slug, id, flag, initial, readOnly }: { slug: string; id: string; flag: (typeof FLAGS)[number]; initial: boolean; readOnly: boolean }) {
  const [on, setOn] = useState(initial);
  const auto = useAutosave<boolean>({ initial, delay: 0, save: (v) => save(slug, id)({ [flag.key]: v }) });
  return (
    <li className="flex items-start justify-between gap-3 py-3">
      <Switch
        checked={on}
        disabled={readOnly}
        onCheckedChange={(v) => {
          setOn(v);
          void auto.commit(v);
        }}
        label={flag.label}
        description={flag.description}
      />
      <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
    </li>
  );
}

/** Stops, matching, tracking, the A/B winner and follow-on sequences. Every change saves straight away. */
export function SettingsForm({ slug, id, settings, customLabels, readOnly }: { slug: string; id: string; settings: CampaignSettings; customLabels: { key: string; name: string }[]; readOnly: boolean }) {
  const winnerInitial = { enabled: settings.auto_winner?.enabled ?? true, metric: settings.auto_winner?.metric ?? "replies", min_sample: settings.auto_winner?.min_sample ?? 100 } as const;
  const [winner, setWinner] = useState<{ enabled: boolean; metric: "replies" | "positive"; min_sample: number }>(winnerInitial);
  const winnerAuto = useAutosave({
    initial: winner,
    delay: 500,
    validate: (v) => settingsProblem({ auto_winner: v }),
    save: (v) => save(slug, id)({ auto_winner: v }),
  });
  const setW = (patch: Partial<typeof winner>) => {
    const next = { ...winner, ...patch };
    setWinner(next);
    winnerAuto.change(next);
  };

  const [subs, setSubs] = useState<Subsequence[]>(settings.subsequences ?? []);
  const subsAuto = useAutosave<Subsequence[]>({
    initial: settings.subsequences ?? [],
    delay: 1000,
    validate: (v) => settingsProblem({ subsequences: v }),
    save: (v) => save(slug, id)({ subsequences: v }),
  });
  const setS = (next: Subsequence[]) => {
    setSubs(next);
    subsAuto.change(next);
  };
  const labelOptions = [...BUILT_IN_LABELS.filter((l) => l.key !== "unsubscribe").map((l) => ({ value: l.key, label: l.name })), ...customLabels.map((c) => ({ value: c.key, label: c.name }))];

  return (
    <div className="flex flex-col gap-6">
      {readOnly ? <p className="text-xs text-fg-2">These were approved with the campaign, so they can&apos;t change now.</p> : null}
      <Card className="px-4">
        <ul className="divide-y divide-line">
          {FLAGS.map((f) => (
            <FlagRow key={f.key} slug={slug} id={id} flag={f} initial={settings[f.key] ?? (f.key === "allow_catch_all" ? settings.allow_risky : undefined) ?? DEFAULTS[f.key]} readOnly={readOnly} />
          ))}
        </ul>
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-body font-semibold">Pick a winner automatically</h3>
          <SaveStatus state={winnerAuto.state} onRetry={() => void winnerAuto.retry()} />
        </div>
        <Switch
          checked={winner.enabled}
          disabled={readOnly}
          onCheckedChange={(v) => setW({ enabled: v })}
          label="Send the winning version to everyone else"
          description="Once one version is clearly better (the same test climbOS uses for experiments), everyone left gets that one."
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className="text-ui font-medium">Better at</span>
            <Select
              aria-label="Winner is picked on"
              value={winner.metric}
              disabled={readOnly || !winner.enabled}
              onValueChange={(v) => setW({ metric: v === "positive" ? "positive" : "replies" })}
              options={[
                { value: "replies", label: "Getting replies" },
                { value: "positive", label: "Getting interested replies" },
              ]}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-ui font-medium">After at least (emails per version)</span>
            <NumberInput aria-label="Minimum emails per version" value={winner.min_sample} min={20} max={10000} disabled={readOnly || !winner.enabled} onValueChange={(v) => setW({ min_sample: v ?? 100 })} />
          </label>
        </div>
        {winnerAuto.state.status === "invalid" ? <p role="alert" className="text-xs text-red">{winnerAuto.state.message}</p> : null}
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-body font-semibold">Follow-on emails after a reply</h3>
          <SaveStatus state={subsAuto.state} onRetry={() => void subsAuto.retry()} />
        </div>
        <p className="text-xs text-fg-2">
          When a reply gets a label, send a short follow-on in the same thread, like a meeting nudge for Interested. You approve these with the campaign. Anything you write in the Unibox is still sent only when you click Send.
        </p>
        {subs.map((sub, i) => (
          <div key={i} className="flex flex-col gap-3 rounded-chip bg-surface-2 p-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <label className="flex min-w-48 flex-col gap-1.5">
                <span className="text-ui font-medium">When a reply is labelled</span>
                <Select aria-label="Reply label" value={sub.label} disabled={readOnly} options={labelOptions} onValueChange={(v) => setS(subs.map((x, j) => (j === i ? { ...x, label: v } : x)))} />
              </label>
              {!readOnly ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => setS(subs.filter((_, j) => j !== i))}>
                  Remove
                </Button>
              ) : null}
            </div>
            {sub.steps.map((st, k) => (
              <div key={k} className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2 text-ui text-fg-2">
                  <span>Email {k + 1}, wait</span>
                  <NumberInput
                    aria-label={`Days before follow-on email ${k + 1}`}
                    value={st.delay_days}
                    min={1}
                    max={30}
                    size="sm"
                    className="w-20"
                    disabled={readOnly}
                    onValueChange={(v) => setS(subs.map((x, j) => (j === i ? { ...x, steps: x.steps.map((y, m) => (m === k ? { ...y, delay_days: v ?? 2 } : y)) } : x)))}
                  />
                  <span>days</span>
                  {!readOnly && sub.steps.length > 1 ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setS(subs.map((x, j) => (j === i ? { ...x, steps: x.steps.filter((_, m) => m !== k) } : x)))}>
                      Remove email
                    </Button>
                  ) : null}
                </div>
                <textarea
                  aria-label={`Follow-on email ${k + 1}`}
                  value={st.body}
                  rows={4}
                  maxLength={5000}
                  disabled={readOnly}
                  onChange={(e) => setS(subs.map((x, j) => (j === i ? { ...x, steps: x.steps.map((y, m) => (m === k ? { ...y, body: e.target.value } : y)) } : x)))}
                  onBlur={() => void subsAuto.flush()}
                  className={`${textareaClass} resize-none`}
                />
              </div>
            ))}
            {!readOnly && sub.steps.length < 3 ? (
              <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setS(subs.map((x, j) => (j === i ? { ...x, steps: [...x.steps, { body: "", delay_days: 3 }] } : x)))}>
                Add another email
              </Button>
            ) : null}
          </div>
        ))}
        {!readOnly && subs.length < 3 ? (
          <Button
            type="button"
            variant="secondary"
            className="self-start"
            onClick={() => setS([...subs, { label: subs.some((s) => s.label === "interested") ? "question" : "interested", steps: [{ body: "Hi {{first_name|there}}, here's a link to pick a time if that's easier.", delay_days: 2 }] }])}
          >
            Add a follow-on
          </Button>
        ) : null}
        {subsAuto.state.status === "invalid" ? <p role="alert" className="text-xs text-red">{subsAuto.state.message}</p> : null}
      </Card>
    </div>
  );
}
