"use client";

import { useCallback, useEffect, useState } from "react";
// Direct imports, not the @/components/ui barrel (see settings/setting-fields.tsx).
import { Button, Pill } from "@/components/ui";
import { Select, type SelectGroup, type SelectOption } from "@/components/ui/select";
import { PendingProgress, ProgressBar } from "@/components/progress";
import { inputClass } from "@/components/ui/styles";

// Admin › Assistant (owner decisions 2026-12-03): the cloud model that answers the assistant, a backup model for when
// it fails, an optional assistant-only key per provider, and a Test button. The engine answers it at
// /__climbos/ai/assistant-admin/{view, save, test} (apps/mac/src-tauri/src/api/ai/assistant_settings.rs) and refuses
// anyone but an Owner or Admin. Every change saves itself.

export type ModelRef = { provider: string; model: string };
export type AssistantView = {
  checked: string;
  providers: {
    provider: string;
    label: string;
    models: { id: string; label: string; note: string }[];
    sharedKey: { last4: string } | null;
    assistantKey: { last4: string; savedAt: string | null } | null;
  }[];
  main: ModelRef | null;
  backup: ModelRef | null;
  today: { assistantUsd: number; assistantSteps: number; allCloudUsd: number; dailyLimitUsd: number | null };
};
export type TestResult = { ok: true; costUsd: number; reply: string; toolRoundTrip: boolean; model: string; keySource: string } | { ok: false; error: string; costUsd?: number; model?: string };

const BASE = "/__climbos/ai/assistant-admin";
const NONE = "none";
/** Waits shorter than this show nothing; longer ones show a bar and what is happening (climbOS UI rules). */
const SHOW_AFTER_MS = 500;

export const usd = (n: number) => (n === 0 ? "$0" : n < 0.1 ? `$${n.toFixed(4)}` : n < 100 ? `$${n.toFixed(2)}` : `$${Math.round(n)}`);
const refOf = (v: string): ModelRef | null => {
  if (v === NONE || !v.includes("|")) return null;
  const [provider, model] = v.split("|") as [string, string];
  return { provider, model };
};
const valueOf = (r: ModelRef | null) => (r ? `${r.provider}|${r.model}` : NONE);

async function post<T>(path: string, body: object): Promise<T> {
  const r = await fetch(`${BASE}/${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error ?? "That didn't work. Please try again.");
  return j;
}

/** True once `busy` has lasted longer than SHOW_AFTER_MS. */
function useSlow(busy: boolean) {
  const [slow, setSlow] = useState(false);
  if (!busy && slow) setSlow(false);
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => setSlow(true), SHOW_AFTER_MS);
    return () => clearTimeout(t);
  }, [busy]);
  return slow;
}

export function AssistantSettingsPanel() {
  const [view, setView] = useState<AssistantView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const loadingSlow = useSlow(view === null && error === null);
  const savingSlow = useSlow(saving !== null);

  useEffect(() => {
    let live = true;
    post<AssistantView>("view", {})
      .then((v) => live && setView(v))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, []);

  const save = useCallback(async (body: object, what: string) => {
    setSaving(what);
    setSaved(null);
    setError(null);
    try {
      setView(await post<AssistantView>("save", body));
      setSaved(what);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't save. Please try again.");
    } finally {
      setSaving(null);
    }
  }, []);

  if (!view) {
    return (
      <div className="flex flex-col gap-2 px-4 py-4">
        {error ? <p role="alert" className="text-meta text-red">{error}</p> : loadingSlow ? <ProgressBar label="Loading the assistant's settings" /> : null}
        {!error && loadingSlow ? <p className="text-meta text-fg-2">Loading the assistant&apos;s settings…</p> : null}
      </div>
    );
  }

  const groups = (withNone: boolean): (SelectOption | SelectGroup)[] => [
    ...(withNone ? [{ value: NONE, label: "No backup" }] : []),
    ...view.providers.map((p) => ({ label: p.label, options: p.models.map((m) => ({ value: `${p.provider}|${m.id}`, label: m.label, description: m.note, textValue: `${p.label} ${m.label}` })) })),
  ];
  const status = (what: string) =>
    saving === what ? (savingSlow ? <span className="text-meta text-fg-2">Saving…</span> : null) : saved === what ? <span className="text-meta text-fg-2">Saved</span> : null;
  const t = view.today;

  return (
    <div className="flex flex-col divide-y divide-line" aria-label="Assistant settings">
      {error ? (
        <p role="alert" className="px-4 py-3 text-meta text-red">
          {error}
        </p>
      ) : null}
      <section className="flex flex-col gap-2 px-4 py-3" aria-labelledby="assistant-main">
        <div className="flex items-center gap-2">
          <h3 id="assistant-main" className="text-ui font-medium text-fg">Main model</h3>
          {status("main")}
        </div>
        <p className="text-meta text-fg-2">Answers every assistant message first; this Mac&apos;s model steps in only if the cloud fails or has no key.</p>
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="Main model" className="w-80 max-w-full" placeholder="The team's cloud chain (default)" options={groups(false)} value={valueOf(view.main)} disabled={saving !== null} onValueChange={(v) => void save({ main: refOf(v) }, "main")} />
          <TestButton which="main" chosen={view.main} />
        </div>
      </section>

      <section className="flex flex-col gap-2 px-4 py-3" aria-labelledby="assistant-backup">
        <div className="flex items-center gap-2">
          <h3 id="assistant-backup" className="text-ui font-medium text-fg">Backup model</h3>
          {status("backup")}
        </div>
        <p className="text-meta text-fg-2">Used when the main model fails; it can be another provider&apos;s.</p>
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="Backup model" className="w-80 max-w-full" options={groups(true)} value={valueOf(view.backup)} disabled={saving !== null || !view.main} onValueChange={(v) => void save({ backup: refOf(v) }, "backup")} />
          <TestButton which="backup" chosen={view.backup} />
        </div>
      </section>

      <section className="flex flex-col gap-2 px-4 py-3" aria-labelledby="assistant-keys">
        <h3 id="assistant-keys" className="text-ui font-medium text-fg">Keys</h3>
        <p className="text-meta text-fg-2">The team&apos;s keys in Admin › API keys by default; an assistant-only key overrides one for the assistant.</p>
        <ul className="flex flex-col divide-y divide-line">
          {view.providers.map((p) => (
            <KeyRow key={p.provider} provider={p} busy={saving !== null} status={status(`key:${p.provider}`)} save={save} />
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-1 px-4 py-3" aria-labelledby="assistant-today">
        <h3 id="assistant-today" className="text-ui font-medium text-fg">Spending today</h3>
        <p className="tnum text-meta text-fg-2">
          The assistant: {usd(t.assistantUsd)} over {t.assistantSteps} {t.assistantSteps === 1 ? "answer" : "answers"}. All cloud AI: {usd(t.allCloudUsd)}
          {t.dailyLimitUsd != null ? ` of the ${usd(t.dailyLimitUsd)} daily limit` : ", no daily limit"}. It goes through the team budget like every AI feature.
        </p>
      </section>
    </div>
  );
}

function KeyRow({ provider: p, busy, status, save }: { provider: AssistantView["providers"][number]; busy: boolean; status: React.ReactNode; save: (body: object, what: string) => Promise<void> }) {
  const [value, setValue] = useState("");
  const what = `key:${p.provider}`;
  // Saves itself on Enter or when the field is left, once something long enough is pasted.
  const commit = () => {
    const v = value.trim();
    if (v.length < 20) return;
    setValue("");
    void save({ key: { provider: p.provider, value: v } }, what);
  };
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <span className="w-36 shrink-0 text-ui text-fg">{p.label}</span>
      <span className="min-w-0 flex-1 truncate text-meta text-fg-2">
        {p.assistantKey ? (
          <>Assistant-only key ••••{p.assistantKey.last4}{p.sharedKey ? ` (overrides the team key ••••${p.sharedKey.last4})` : ""}</>
        ) : p.sharedKey ? (
          <>Uses the team key ••••{p.sharedKey.last4} from Admin › API keys</>
        ) : (
          <>No key yet</>
        )}
      </span>
      {status}
      {p.assistantKey ? (
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void save({ removeKey: p.provider }, what)}>
          Remove assistant-only key
        </Button>
      ) : (
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label={`Assistant-only ${p.label} key`}
          placeholder="Paste an assistant-only key"
          className={`${inputClass} h-8 w-64 max-w-full`}
          value={value}
          disabled={busy}
          onChange={(e) => setValue(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
          }}
        />
      )}
    </li>
  );
}

function TestButton({ which, chosen }: { which: "main" | "backup"; chosen: ModelRef | null }) {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const slow = useSlow(running);
  const run = async () => {
    setRunning(true);
    setResult(null);
    try {
      setResult(await post<TestResult>("test", { which }));
    } catch (e) {
      setResult({ ok: false, error: e instanceof Error ? e.message : "The test didn't run. Please try again." });
    } finally {
      setRunning(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <Button variant="secondary" size="sm" disabled={!chosen || running} onClick={() => void run()}>
          Test
        </Button>
        {result?.ok ? (
          <span className="flex min-w-0 items-center gap-2 text-meta text-fg-2">
            <Pill tone="good">OK</Pill>
            <span className="tnum truncate">
              Cost {usd(result.costUsd)}
              {result.toolRoundTrip ? " · tool round-trip passed" : " · answered without the tool"}
            </span>
          </span>
        ) : null}
      </div>
      {running && slow ? <PendingProgress pending stages={["Sending a tiny test message", "Waiting for the model to call the test tool", "Sending the tool's answer back"]} expectedMs={6_000} title="Testing the model" /> : null}
      {result && !result.ok ? (
        <p role="alert" className="break-words text-meta text-red">
          {result.error}
        </p>
      ) : null}
    </div>
  );
}
