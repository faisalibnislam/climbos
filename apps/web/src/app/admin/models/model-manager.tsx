"use client";

import { useState, type ReactNode } from "react";
// Direct imports, not the @/components/ui barrel (see admin/settings/setting-fields.tsx).
import { Button, Pill } from "@/components/ui";
import { Switch } from "@/components/ui/choices";
import { useConfirm } from "@/components/ui/confirm";
import { Disclosure } from "@/components/ui/disclosure";
import { Select } from "@/components/ui/select";
import { ProgressBar } from "@/components/progress";
import { Tooltip } from "@/components/ui/tooltip";
import { IconCircleCheck } from "@/components/icons";

// Admin › Local AI models, the model manager (Mac app only; docs/mac-architecture-plan.md stage 2b, "Model manager").
// Top to bottom: what this Mac is and how ready local AI is, with one "Download recommended" button and every download
// (live bytes, speed, time left, its place in line, background work paused for someone's request); the models this
// Mac should have; new versions and models waiting for an Owner or Admin; optional bigger models and those too big
// for this Mac (collapsed); the team's Macs; the settings (autosaved). Cards are short: name, status, what it does,
// size and the action; versions, licences, memory and gate scores sit under Details. The engine answers in
// GET /__climbos/models (`manager`, `downloads`) and the POSTs in apps/mac/src/engine/models/api.ts.

type ModelStatus = "not_downloaded" | "downloading" | "checking" | "unverified" | "ready" | "update_available" | "failed";

export type ManagerView = {
  tier: string;
  totalMemory: number;
  /** The chip ("Apple M5 Pro"), or null from an older app. */
  chip?: string | null;
  mode?: "balanced" | "faster" | "quality";
  disk: { modelsBytes: number; freeBytes: number | null; minFreeBytes: number };
  loadedLlm: string | null;
  policy: { autoUpdate: boolean; autoDownload?: boolean; pauseOnMetered: boolean; pauseOnBattery: boolean; overrides: Record<string, string> };
  canManage: boolean;
  /** What this Mac should have, what's missing, and how ready local AI is (engines from 1.2.03 on). */
  recommended?: { models: string[]; missing: string[]; missingBytes: number; ready: number; features: number; cloudOnly: number; auto: { on: boolean; why: string | null } };
  work: { kind: string; name: string; label: string; done: number; total: number; startedAt: number; what: string; slow: string | null } | null;
  lastCheck: { at: string; ok: boolean; error: string | null; found: number } | null;
  nextCheck: string | null;
  models: {
    name: string;
    label: string;
    role: string;
    purpose: string;
    licence: string;
    version: string;
    repo: string;
    bytes: number;
    memory: number;
    minTier: string;
    forThisMac: boolean;
    status: ModelStatus;
    statusWhy: string | null;
    lastUsed: string | null;
    loaded: boolean;
    inUse: boolean;
    uses: { feature: string; label: string; why: string; score: number | null }[];
    rollback: { to: string; until: string } | null;
    group?: "recommended" | "optional" | "too_big";
    powers?: string;
    removed?: { by: string; at: string } | null;
    previous?: { version: string; bytes: number } | null;
    stopped?: string | null;
  }[];
  /** The models folder in parts that add up, with each unfinished file. */
  storage?: { modelsBytes: number; models: number; trialsBytes: number; previousBytes: number; unfinishedBytes: number; unfinished: { path: string; label: string; why: string; bytes: number; active: boolean }[] };
  /** Models on this Mac no feature uses in the current mode. */
  unused?: { names: string[]; bytes: number };
  features: { feature: string; label: string; kind: string; model: string | null; why: string; balanced: string | null; override: string | null; options: { name: string; label: string; score: number; bytes: number; bigger: boolean; fits: boolean }[] }[];
  candidates: { key: string; kind: "update" | "new_model"; name: string; label: string; role: string; family: string; repo: string; licence: string; bytes: number; minTier: string; status: string; why: string; foundAt: string; updatedAt: string; version: string; needsApproval?: boolean; plan?: { why?: string } | null }[];
  history: { id: string; at: string; kind: string; model: string; from: string | null; to: string; reason: string; by: string }[];
  team: { deviceId: string; name: string; thisMac: boolean; updatedAt: string | null; report: { tier: string; mode: string; autoUpdate: boolean; diskUsedMb: number; diskFreeGb: number | null; models: { name: string; version: string; status: string }[]; features: Record<string, string | null>; lastCheck: string | null; switches: number } | null }[] | null;
};

/** A download as the engine shows it (view().downloads): running, waiting its turn, or background work paused for someone's. */
export type DownloadRow = {
  name: string;
  label?: string;
  received: number;
  total: number;
  startedAt: number;
  staging?: boolean;
  priority?: "person" | "background";
  state?: "running" | "queued" | "paused";
  position?: number | null;
  pausedFor?: string | null;
  bytesPerSecond?: number | null;
  secondsLeft?: number | null;
  slow?: boolean;
};

type Post = (path: string, body: object, what: string) => Promise<Record<string, unknown> | null>;

const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
const ofSize = (r: number, t: number) => (t >= 1e9 ? `${(r / 1e9).toFixed(1)} of ${(t / 1e9).toFixed(1)} GB` : `${Math.round(r / 1e6)} of ${Math.max(1, Math.round(t / 1e6))} MB`);
const tierText = (t: string) => t.replace("gb", " GB");
const MODE: Record<string, string> = { balanced: "Balanced", faster: "Faster", quality: "Higher quality" };
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} days ago`;
}

function inTime(iso: string, now = Date.now()): string {
  const s = Math.round((Date.parse(iso) - now) / 1000);
  if (s <= 60) return "soon";
  if (s < 3600) return `in ${Math.round(s / 60)} min`;
  if (s < 86_400) return `in ${Math.round(s / 3600)} h`;
  return `in ${Math.round(s / 86_400)} days`;
}

/** "about 2 min left", from the engine's pace (or bytes over time from an older engine). */
function leftText(secondsLeft: number | null | undefined): string | null {
  if (secondsLeft === null || secondsLeft === undefined || !Number.isFinite(secondsLeft)) return null;
  if (secondsLeft < 5) return "almost done";
  return secondsLeft >= 90 ? `about ${Math.round(secondsLeft / 60)} min left` : `about ${Math.round(secondsLeft)} s left`;
}

const STATUS: Record<ModelStatus, { label: string; tone: "good" | "neutral" | "warn" | "bad" | "info" }> = {
  ready: { label: "Ready", tone: "good" },
  downloading: { label: "Downloading", tone: "info" },
  checking: { label: "Checking", tone: "info" },
  unverified: { label: "Checksum pending", tone: "warn" },
  update_available: { label: "Update available", tone: "info" },
  failed: { label: "Failed", tone: "bad" },
  not_downloaded: { label: "Not downloaded", tone: "neutral" },
};

const CANDIDATE: Record<string, { label: string; tone: "good" | "neutral" | "warn" | "bad" | "info" }> = {
  found: { label: "Waiting", tone: "neutral" },
  downloading: { label: "Downloading", tone: "info" },
  checking: { label: "Checking", tone: "info" },
  gating: { label: "Quality check", tone: "info" },
  passed: { label: "Passed", tone: "good" },
  switched: { label: "In use", tone: "good" },
  failed: { label: "Not used", tone: "bad" },
  held: { label: "Held", tone: "warn" },
};

const joinAnd = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** What removing a model means, for the app's own confirm dialog: the space and which features use the cloud instead. */
function removeBody(x: Model): string {
  const feats = x.uses.map((u) => u.label);
  const cloud = feats.length
    ? `${joinAnd(feats)} will use cloud AI until it's downloaded again.`
    : x.group === "recommended"
      ? "What it does here stops on this Mac until it's downloaded again."
      : "No feature uses it on this Mac now.";
  return `Frees ${size(x.bytes + (x.previous?.bytes ?? 0))}. ${cloud} Automatic downloads skip it until someone downloads it again.`;
}

const ROLE: Record<string, string> = { llm: "Language model", embed: "Embeddings", entities: "Entities", speech: "Voice" };

/** One download: a bar with what's happening, the bytes, speed and time left, what's slow, and Stop. */
function DownloadLine({ d, onStop, stopping }: { d: DownloadRow; onStop?: () => void; stopping?: boolean }) {
  const label = d.label ?? d.name;
  const state = d.state ?? "running";
  // The engine measures the pace (speed over the last ~10 s, time left, slow) and ships with this page.
  const speed = d.bytesPerSecond ?? null;
  const left = leftText(d.secondsLeft);
  const what =
    state === "paused"
      ? `${label}${d.staging ? " (to check before a switch)" : ""}: paused at ${ofSize(d.received, d.total)}`
      : state === "queued"
        ? `${label}: waiting, ${ordinal(d.position ?? 1)} in line · ${size(d.total)}`
        : `Downloading ${label}${d.staging ? " to check before a switch" : ""} · ${ofSize(d.received, d.total)}${speed ? ` · ${size(speed)}/s` : ""}${left ? ` · ${left}` : ""}`;
  return (
    <li className="flex flex-col gap-1">
      {state === "running" ? <ProgressBar percent={d.total > 0 ? (100 * d.received) / d.total : null} label={`Downloading ${label}`} /> : null}
      <div className="flex items-center gap-2">
        <p className="tnum min-w-0 flex-1 text-meta text-fg-2">{what}</p>
        {onStop && state !== "paused" ? (
          <Button size="sm" variant="secondary" pending={stopping} onClick={onStop}>
            {state === "queued" ? "Take out of line" : "Stop"}
          </Button>
        ) : null}
      </div>
      {state === "paused" && d.pausedFor ? <p className="text-meta text-fg-2">Paused for {d.pausedFor}, which someone asked for; it resumes where it stopped after that.</p> : null}
      {state === "running" && d.slow ? <p className="text-meta text-amber">Slow connection: it keeps going in the background and resumes where it stopped if the app closes.</p> : null}
    </li>
  );
}

/** The manager's own work that isn't a download (an update check, a checksum, a quality check, a switch). */
function WorkLine({ work }: { work: NonNullable<ManagerView["work"]> }) {
  const bytes = work.kind === "verify";
  return (
    <div className="flex flex-col gap-1" aria-live="polite">
      <ProgressBar percent={work.total > 1 ? (100 * work.done) / work.total : null} label={work.what} />
      <p className="tnum text-meta text-fg-2">
        {work.what}
        {bytes && work.total > 1 ? ` · ${ofSize(work.done, work.total)}` : work.total > 1 ? ` (${work.done} of ${work.total})` : ""}
      </p>
      {work.slow ? <p className="text-meta text-amber">{work.slow}</p> : null}
    </div>
  );
}

function SectionHead({ id, title, sub }: { id: string; title: string; sub?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <h3 id={id} className="text-ui font-medium text-fg">
        {title}
      </h3>
      {sub ? <p className="truncate text-meta text-fg-2">{sub}</p> : null}
    </div>
  );
}

type Model = ManagerView["models"][number];

/** A short card: name, status, what it does here, size, and the action; the rest under Details. */
function ModelCard({ x, m, download, post, busy, compact }: { x: Model; m: ManagerView; download: DownloadRow | null; post: Post; busy: string | null; compact?: boolean }) {
  const ask = useConfirm();
  const can = m.canManage;
  const st =
    download?.state === "queued"
      ? { label: "Waiting", tone: "info" as const }
      : download?.state === "paused"
        ? { label: "Paused", tone: "warn" as const }
        : download?.state === "running" && download.total > 0
          ? { label: `Downloading ${Math.floor((100 * download.received) / download.total)}%`, tone: "info" as const }
          : x.stopped
            ? { label: "Stopped", tone: "warn" as const }
            : x.removed
              ? { label: "Removed", tone: "neutral" as const }
              : STATUS[x.status];
  const hasFiles = x.status !== "not_downloaded" || Boolean(x.stopped);
  if (compact) {
    return (
      <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2" aria-label={x.label}>
        <p className="min-w-0 flex-1 basis-72 text-meta text-fg-2">
          <span className="text-ui text-fg">{x.label}</span> · {size(x.bytes)} · {x.powers ?? `Needs a Mac with ${tierText(x.minTier)} or more`}
        </p>
      </li>
    );
  }
  return (
    <li className="flex flex-col gap-1.5 py-3" aria-label={x.label}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
          <p className="flex flex-wrap items-center gap-2 text-ui font-medium text-fg">
            {x.label}
            <Pill tone={st.tone}>{st.label}</Pill>
            {x.loaded ? <span className="text-meta font-normal text-fg-2">loaded</span> : null}
          </p>
          <p className="text-meta text-fg-2">{x.powers || x.purpose}</p>
          <p className="tnum text-meta text-fg-2">
            {size(x.bytes)}
            {x.statusWhy && !x.stopped ? ` · ${x.statusWhy}` : ""}
            {x.removed && !download ? ` · Removed by ${x.removed.by}${x.uses.length || x.group === "recommended" ? " · features use the cloud" : ""}` : ""}
          </p>
          {x.stopped ? <p className="text-meta text-amber">{x.stopped}</p> : null}
          {x.previous ? (
            <p className="tnum text-meta text-fg-2">
              Previous version kept for rollback{x.rollback ? ` until ${new Date(x.rollback.until).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""} · {size(x.previous.bytes)}
            </p>
          ) : null}
        </div>
        {can ? (
          <div className="flex flex-wrap items-center gap-2">
            {(x.status === "not_downloaded" || x.status === "failed" || x.stopped) && !download ? (
              x.forThisMac || x.group !== "too_big" ? (
                <Button size="sm" variant="secondary" pending={busy === `install:${x.name}`} onClick={() => void post("install", { name: x.name }, `install:${x.name}`)}>
                  {x.stopped ? "Retry" : "Download"}
                </Button>
              ) : null
            ) : null}
            {download && download.state !== "paused" ? (
              <Button size="sm" variant="secondary" pending={busy === `cancel:${x.name}`} onClick={() => void post("cancel", { name: x.name }, `cancel:${x.name}`)}>
                {download.state === "queued" ? "Take out of line" : "Stop"}
              </Button>
            ) : null}
            {hasFiles && x.status !== "downloading" && !download ? (
              <Button
                size="sm"
                variant="secondary"
                pending={busy === `remove:${x.name}`}
                onClick={async () => {
                  const ok = await ask({ title: `Remove ${x.label}?`, body: removeBody(x), confirmLabel: "Remove", destructive: true });
                  if (ok) void post("remove", { name: x.name }, `remove:${x.name}`);
                }}
              >
                Remove
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {can && (x.rollback || x.previous) ? (
        <div className="flex flex-wrap gap-2">
          {x.rollback ? (
            <Button
              size="sm"
              variant="secondary"
              pending={busy === `rollback:${x.name}`}
              onClick={async () => {
                const ok = await ask({ title: `Roll back ${x.label}?`, body: `Goes back to its previous version. The new version isn't tried again.`, confirmLabel: "Roll back" });
                if (ok) void post("rollback", { name: x.name }, `rollback:${x.name}`);
              }}
            >
              Roll back
            </Button>
          ) : null}
          {x.previous ? (
            <Button
              size="sm"
              variant="secondary"
              pending={busy === `remove-previous:${x.name}`}
              onClick={async () => {
                const ok = await ask({ title: `Remove ${x.label}'s previous version?`, body: `Frees ${size(x.previous!.bytes)}. Roll back is no longer possible afterwards.`, confirmLabel: "Remove", destructive: true });
                if (ok) void post("remove-previous", { name: x.name }, `remove-previous:${x.name}`);
              }}
            >
              Remove previous version
            </Button>
          ) : null}
        </div>
      ) : null}
      <Disclosure summary={<span className="text-meta text-fg-2">Details</span>} panelClassName="flex flex-col gap-1 pt-1.5 pl-5">
        <p className="tnum text-meta text-fg-2">
          {ROLE[x.role] ?? x.role} · about {size(x.memory)} memory while it runs · {x.licence} · {tierText(x.minTier)} Macs and up · last used {ago(x.lastUsed)}
        </p>
        <Tooltip content={x.version} className="flex min-w-0 max-w-full">
          <p className="truncate font-mono text-caption text-fg-2">{x.version}</p>
        </Tooltip>
        {x.uses.length ? (
          <ul className="flex flex-col gap-0.5 text-meta text-fg-2">
            {x.uses.map((u) => (
              <li key={u.feature} className="tnum">
                <span className="text-fg">{u.label}</span>
                {u.score !== null ? ` · quality score ${u.score.toFixed(2)}` : ""}
              </li>
            ))}
          </ul>
        ) : x.status === "not_downloaded" ? null : (
          <p className="text-meta text-fg-2">No feature uses it on this Mac now.</p>
        )}
        {x.rollback ? <p className="font-mono text-caption text-fg-2">Previous version: {x.rollback.to}</p> : null}
        {can ? (
          <div className="flex flex-wrap gap-2 pt-1">
            {x.status === "ready" || x.status === "update_available" || x.status === "unverified" ? (
              <Button size="sm" variant="secondary" disabled={Boolean(m.work)} pending={busy === `recheck:${x.name}`} onClick={() => void post("recheck", { name: x.name }, `recheck:${x.name}`)}>
                Re-check
              </Button>
            ) : null}
            {x.role === "llm" && (x.status === "ready" || x.status === "update_available") ? (
              <Button size="sm" variant="secondary" disabled={Boolean(m.work)} pending={busy === `gate:${x.name}`} onClick={() => void post("gate", { name: x.name }, `gate:${x.name}`)}>
                Re-run quality check
              </Button>
            ) : null}
          </div>
        ) : null}
      </Disclosure>
    </li>
  );
}

type Candidate = ManagerView["candidates"][number];

/** A trial (a new version or model staged and checked on this Mac): what's happening, its live download, and its actions. */
function TrialRow({ c, m, download, post, busy }: { c: Candidate; m: ManagerView; download: DownloadRow | null; post: Post; busy: string | null }) {
  const ask = useConfirm();
  const can = m.canManage;
  const waitingSwitch = c.status === "passed" && (c.needsApproval || !m.policy.autoUpdate);
  const pill = waitingSwitch ? { label: "Ready to switch", tone: "good" as const } : download?.state === "paused" ? { label: "Paused", tone: "warn" as const } : c.status === "stopped" ? { label: "Stopped", tone: "warn" as const } : (CANDIDATE[c.status] ?? { label: c.status, tone: "neutral" as const });
  const remove = async () => {
    const ok = await ask({ title: `Remove ${c.label}?`, body: `Its download stops and its files go${c.bytes ? ` (up to ${size(c.bytes)})` : ""}. ${c.kind === "new_model" ? "It isn't tried again on this Mac." : "A newer version is still tried."}`, confirmLabel: "Remove", destructive: true });
    if (ok) void post("remove-candidate", { key: c.key }, `remove-candidate:${c.key}`);
  };
  return (
    <li className="flex flex-col gap-1 py-2" aria-label={c.label}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 flex-1 basis-80 flex-col gap-0.5">
          <p className="flex flex-wrap items-center gap-2 text-ui text-fg">
            {c.label}
            <Pill tone={pill.tone}>{pill.label}</Pill>
          </p>
          <p className={`text-meta ${c.status === "stopped" ? "text-amber" : "text-fg-2"}`}>{waitingSwitch ? c.plan?.why || c.why : c.why}</p>
          <p className="tnum text-meta text-fg-2">
            {c.kind === "update" ? "New version" : `New ${c.family} model`} · {c.bytes ? size(c.bytes) : "size unknown"}
            {waitingSwitch ? " · passed its quality check on this Mac" : ""}
          </p>
        </div>
        {can ? (
          <div className="flex flex-wrap items-center gap-2">
            {waitingSwitch ? (
              <Button size="sm" pending={busy === `switch:${c.key}`} onClick={() => void post("switch", { key: c.key }, `switch:${c.key}`)}>
                Switch
              </Button>
            ) : null}
            {c.status === "stopped" || c.status === "failed" ? (
              <Button size="sm" variant="secondary" pending={busy === `retry:${c.key}`} onClick={() => void post("retry-candidate", { key: c.key }, `retry:${c.key}`)}>
                Retry
              </Button>
            ) : null}
            {download?.state === "running" ? (
              <Button size="sm" variant="secondary" pending={busy === `cancel:${c.name}`} onClick={() => void post("cancel", { name: c.name }, `cancel:${c.name}`)}>
                Stop
              </Button>
            ) : null}
            {c.status !== "switched" && c.status !== "gating" && c.status !== "checking" ? (
              <Button size="sm" variant="secondary" pending={busy === `remove-candidate:${c.key}`} onClick={() => void remove()}>
                Remove
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {download ? (
        <ul className="flex flex-col">
          <DownloadLine d={download} />
        </ul>
      ) : null}
    </li>
  );
}

export function ModelManagerPanel({ m, downloads, post, busy, settings }: { m: ManagerView; downloads: DownloadRow[]; post: Post; busy: string | null; settings?: ReactNode }) {
  const [warnings, setWarnings] = useState<Record<string, string>>({});
  const can = m.canManage;
  const label = (name: string) => m.models.find((y) => y.name === name)?.label ?? name;
  const free = m.disk.freeBytes;
  const group = (x: Model) => x.group ?? (x.forThisMac ? "recommended" : "too_big");
  const recommended = m.models.filter((x) => group(x) === "recommended");
  const optional = m.models.filter((x) => group(x) === "optional");
  const tooBig = m.models.filter((x) => group(x) === "too_big");
  const rec = m.recommended;
  const missing = rec ? rec.missing.map((n) => m.models.find((x) => x.name === n)).filter((x): x is Model => !!x) : recommended.filter((x) => x.status === "not_downloaded");
  const missingBytes = rec?.missingBytes ?? missing.reduce((n, x) => n + x.bytes, 0);
  const downloadOf = (name: string) => downloads.find((d) => d.name === name && !d.staging) ?? null;
  // Recommended models already on their way (downloading or waiting their turn).
  const coming = recommended.filter((x) => downloadOf(x.name) && x.status !== "ready" && x.status !== "update_available");
  const memoryGb = Math.round(m.totalMemory / 2 ** 30);
  const mode = MODE[m.mode ?? "balanced"] ?? "Balanced";
  const ask = useConfirm();
  // Trials under way or waiting on someone come first; the rest (held, not used, switched) one click away.
  const waiting = m.candidates.filter((c) => (c.status === "passed" && (c.needsApproval || !m.policy.autoUpdate)) || ["downloading", "checking", "gating", "stopped"].includes(c.status) || (c.status === "found" && downloads.some((d) => d.name === c.name && d.staging)));
  const others = m.candidates.filter((c) => !waiting.includes(c));
  const trialDownload = (c: Candidate) => downloads.find((d) => d.name === c.name && d.staging) ?? null;
  const st = m.storage;
  const unused = (m.unused?.names ?? []).map((n) => m.models.find((x) => x.name === n)).filter((x): x is Model => !!x);
  const cleanable = st ? st.unfinished.filter((u) => !u.active) : [];
  const cleanableBytes = cleanable.reduce((n, u) => n + u.bytes, 0);
  const readyLine = rec
    ? rec.ready > 0
      ? `Local AI is ready for ${rec.ready} of ${rec.features} features`
      : rec.features > 0
        ? "Local AI is not set up yet"
        : "No AI feature has a local model for this Mac yet"
    : null;

  return (
    <div className="flex flex-col divide-y divide-line">
      {/* This Mac, how ready local AI is, the one button, and every download. */}
      <section className="flex flex-col gap-3 px-4 py-4" aria-labelledby="mm-summary">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 basis-80 flex-col gap-0.5">
            <h3 id="mm-summary" className="text-ui font-medium text-fg">
              This Mac: {m.chip ? `${m.chip}, ` : ""}
              {memoryGb} GB · {mode}
            </h3>
            {readyLine ? <p className="truncate text-meta text-fg">{readyLine}{rec && rec.cloudOnly ? ` · ${rec.cloudOnly} more use cloud AI until a local model passes its check` : ""}</p> : null}
            <p className="tnum truncate text-meta text-fg-2">
              {st
                ? [
                    `${st.models} ${st.models === 1 ? "model uses" : "models use"} ${size(st.modelsBytes)}`,
                    st.trialsBytes + st.previousBytes ? `trials and previous versions ${size(st.trialsBytes + st.previousBytes)}` : null,
                    st.unfinishedBytes ? `unfinished downloads ${size(st.unfinishedBytes)}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : `${size(m.disk.modelsBytes)} of models on this Mac`}{" "}
              · {free !== null ? `${size(free)} free, at least ${size(m.disk.minFreeBytes)} kept free` : "free space unknown"}
            </p>
          </div>
          {missing.length ? (
            can ? (
              <Button pending={busy === "recommended"} onClick={() => void post("install-recommended", {}, "recommended")}>
                Download recommended ({missing.length} {missing.length === 1 ? "model" : "models"}, {size(missingBytes)})
              </Button>
            ) : (
              <p className="text-meta text-fg-2">An Owner or Admin can download the recommended models.</p>
            )
          ) : coming.length ? (
            <p className="text-meta text-fg">
              Downloading what this Mac needs: {coming.length} {coming.length === 1 ? "model" : "models"} to go
            </p>
          ) : (
            <p className="inline-flex items-center gap-1.5 text-meta text-fg">
              <IconCircleCheck className="size-3.5 text-sage" />
              Everything this Mac needs is downloaded
            </p>
          )}
        </div>
        {can && unused.length ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              pending={busy === "remove-unused"}
              onClick={async () => {
                const bytes = unused.reduce((n, x) => n + x.bytes + (x.previous?.bytes ?? 0), 0);
                const ok = await ask({
                  title: `Remove ${unused.length} unused ${unused.length === 1 ? "model" : "models"}?`,
                  body: `${joinAnd(unused.map((x) => `${x.label} (${size(x.bytes)})`))}. No feature uses ${unused.length === 1 ? "it" : "them"} on this Mac in ${mode} mode. Frees ${size(bytes)}; automatic downloads skip ${unused.length === 1 ? "it" : "them"} until someone downloads ${unused.length === 1 ? "it" : "them"} again.`,
                  confirmLabel: "Remove",
                  destructive: true,
                });
                if (ok) void post("remove-unused", {}, "remove-unused");
              }}
            >
              Remove unused ({unused.length} {unused.length === 1 ? "model" : "models"}, {size(unused.reduce((n, x) => n + x.bytes, 0))})
            </Button>
          </div>
        ) : null}
        {rec && missing.length && rec.auto.on ? (
          <p className="text-meta text-fg-2">
            {rec.auto.why ? `They download by themselves in the background, one at a time. ${rec.auto.why}.` : "They download by themselves in the background, one at a time, when the Mac is idle."}
          </p>
        ) : rec && missing.length && !rec.auto.on ? (
          <p className="text-meta text-fg-2">Automatic downloads are off (Settings below).</p>
        ) : null}
        {downloads.length ? (
          <ul className="flex flex-col gap-2" aria-label="Downloads">
            {downloads.map((d) => (
              <DownloadLine key={`${d.name}:${d.staging ? "s" : "l"}`} d={d} onStop={can ? () => void post("cancel", { name: d.name }, `cancel:${d.name}`) : undefined} stopping={busy === `cancel:${d.name}`} />
            ))}
          </ul>
        ) : null}
        {m.work && m.work.kind !== "download" ? <WorkLine work={m.work} /> : null}
      </section>

      <section className="flex flex-col px-4 py-3" aria-labelledby="mm-recommended">
        <SectionHead id="mm-recommended" title="Recommended for this Mac" sub={`What each feature runs on in ${mode} mode on a ${memoryGb} GB Mac, plus enrichment's models.`} />
        <ul className="flex flex-col divide-y divide-line">
          {recommended.map((x) => (
            <ModelCard key={x.name} x={x} m={m} download={downloadOf(x.name)} post={post} busy={busy} />
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-1 px-4 py-3" aria-labelledby="mm-updates">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <SectionHead
            id="mm-updates"
            title="Ready to switch and updates"
            sub={m.lastCheck ? `Checked ${ago(m.lastCheck.at)}${m.policy.autoUpdate && m.nextCheck ? `, next ${inTime(m.nextCheck)}` : m.policy.autoUpdate ? "" : "; automatic updates are off"}` : "Not checked for updates yet"}
          />
          {can ? (
            <Button size="sm" variant="secondary" pending={busy === "check"} disabled={m.work?.kind === "check"} onClick={() => void post("check", {}, "check")}>
              Check now
            </Button>
          ) : null}
        </div>
        {m.lastCheck?.error ? <p className="text-meta text-amber">{m.lastCheck.error}</p> : null}
        {waiting.length ? (
          <ul className="flex flex-col divide-y divide-line">
            {waiting.map((c) => (
              <TrialRow key={c.key} c={c} m={m} download={trialDownload(c)} post={post} busy={busy} />
            ))}
          </ul>
        ) : (
          <p className="text-meta text-fg-2">Nothing is being tried or waits for an Owner or Admin.</p>
        )}
        {others.length ? (
          <Disclosure summary={<span className="text-meta text-fg-2">Other new versions and models ({others.length})</span>} panelClassName="pt-1 pl-5">
            <ul className="flex flex-col divide-y divide-line">
              {others.map((c) => (
                <TrialRow key={c.key} c={c} m={m} download={trialDownload(c)} post={post} busy={busy} />
              ))}
            </ul>
          </Disclosure>
        ) : null}
        {m.history.length ? (
          <Disclosure summary={<span className="text-meta text-fg-2">Switch history ({m.history.length})</span>} panelClassName="pt-1 pl-5">
            <ul className="flex flex-col gap-1 text-meta text-fg-2">
              {m.history.map((h) => (
                <li key={h.id} className="tnum">
                  <span className="text-fg">{new Date(h.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span> · {label(h.model)}: {h.from ?? "—"} → {h.to} · {h.reason}
                  {h.by === "auto" ? "" : " (by an Admin)"}
                </li>
              ))}
            </ul>
          </Disclosure>
        ) : null}
      </section>

      {st && st.unfinished.length ? (
        <section className="flex flex-col gap-1 px-4 py-3" aria-labelledby="mm-unfinished">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <SectionHead id="mm-unfinished" title={`Unfinished downloads and leftovers (${size(st.unfinishedBytes)})`} sub="Stopped or half-finished downloads and files no model uses; Clean up frees the space." />
            {can && cleanable.length ? (
              <Button
                size="sm"
                variant="secondary"
                pending={busy === "cleanup"}
                onClick={async () => {
                  const ok = await ask({
                    title: `Clean up ${size(cleanableBytes)}?`,
                    body: `Deletes ${cleanable.length} unfinished ${cleanable.length === 1 ? "download or file" : "downloads and files"}. A stopped download starts from the beginning if it's tried again.${st.unfinished.some((u) => u.active) ? " The download running now is kept." : ""}`,
                    confirmLabel: "Clean up",
                    destructive: true,
                  });
                  if (ok) void post("cleanup", {}, "cleanup");
                }}
              >
                Clean up
              </Button>
            ) : null}
          </div>
          <ul className="flex flex-col gap-0.5">
            {st.unfinished.map((u) => (
              <li key={u.path} className="tnum truncate text-meta text-fg-2">
                <span className="text-fg">{u.label}</span> · {u.why} · {size(u.bytes)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {optional.length ? (
        <section className="px-4 py-3" aria-label="Optional, higher quality">
          <Disclosure summary={<span className="text-ui font-medium text-fg">Optional, higher quality ({optional.length})</span>} panelClassName="pl-5">
            <p className="pt-1 text-meta text-fg-2">They fit this Mac but aren&apos;t needed in {mode} mode.</p>
            <ul className="flex flex-col divide-y divide-line">
              {optional.map((x) => (
                <ModelCard key={x.name} x={x} m={m} download={downloadOf(x.name)} post={post} busy={busy} />
              ))}
            </ul>
          </Disclosure>
        </section>
      ) : null}

      {tooBig.length ? (
        <section className="px-4 py-3" aria-label="Not for this Mac">
          <Disclosure summary={<span className="text-ui font-medium text-fg">Not for this Mac ({tooBig.length})</span>} panelClassName="pl-5">
            <ul className="flex flex-col divide-y divide-line">
              {tooBig.map((x) => (
                <ModelCard key={x.name} x={x} m={m} download={null} post={post} busy={busy} compact />
              ))}
            </ul>
          </Disclosure>
        </section>
      ) : null}

      {m.team ? (
        <section className="flex flex-col gap-1 px-4 py-3" aria-labelledby="mm-team">
          <SectionHead id="mm-team" title="Team Macs" />
          <ul className="flex flex-col divide-y divide-line">
            {m.team.map((d) => {
              const r = d.report;
              const local = r ? Object.values(r.features).filter(Boolean).length : 0;
              const total = r ? Object.keys(r.features).length : 0;
              const updates = r?.models.filter((x) => x.status === "update_available").length ?? 0;
              const failed = r?.models.filter((x) => x.status === "failed").length ?? 0;
              return (
                <li key={d.deviceId} className="tnum truncate py-2 text-meta text-fg-2">
                  <span className="text-ui text-fg">{d.name}</span>
                  {d.thisMac ? " (this Mac)" : ""} ·{" "}
                  {r
                    ? `${local ? `ready for ${local} of ${total} features` : "local AI not set up"} · ${tierText(r.tier)} tier · ${(r.diskUsedMb / 1000).toFixed(1)} GB of models${updates ? ` · ${updates} update${updates > 1 ? "s" : ""} waiting` : ""}${failed ? ` · ${failed} failed` : ""}`
                    : "hasn't reported yet (it reports once it runs this version)"}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <section className="flex flex-col gap-2 px-4 py-3" aria-labelledby="mm-settings">
        <SectionHead id="mm-settings" title="Settings" sub="Changes save as you make them and apply to every Mac on the team." />
        <Switch
          checked={m.policy.autoDownload ?? true}
          disabled={!can || busy === "policy:autoDownload"}
          label="Download recommended models by themselves"
          description="In the background, one at a time, when the Mac is idle; someone's own download always goes first."
          onCheckedChange={(on: boolean) => void post("policy", { autoDownload: on }, "policy:autoDownload")}
        />
        <Switch
          checked={m.policy.autoUpdate}
          disabled={!can || busy === "policy:autoUpdate"}
          label="Update models automatically"
          description="A new version switches in only after it passes the same quality check on this Mac."
          onCheckedChange={(on: boolean) => void post("policy", { autoUpdate: on }, "policy:autoUpdate")}
        />
        <Switch
          checked={m.policy.pauseOnBattery}
          disabled={!can || busy === "policy:pauseOnBattery"}
          label="Pause downloads on battery"
          description="Background downloads wait until the Mac is plugged in."
          onCheckedChange={(on: boolean) => void post("policy", { pauseOnBattery: on }, "policy:pauseOnBattery")}
        />
        <Switch
          checked={m.policy.pauseOnMetered}
          disabled={!can || busy === "policy:pauseOnMetered"}
          label="Pause downloads on a metered network"
          description="Background downloads wait for a network that isn't a hotspot or capped."
          onCheckedChange={(on: boolean) => void post("policy", { pauseOnMetered: on }, "policy:pauseOnMetered")}
        />
        <Disclosure summary={<span className="text-ui text-fg">Model per feature</span>} panelClassName="pl-5">
          <p className="pt-1 text-meta text-fg-2">Each feature runs on the smallest model that passed its quality check, unless an Admin picks another.</p>
          <ul className="flex flex-col divide-y divide-line">
            {m.features.map((f) => {
              const options = [
                { value: "", label: `Mode's choice${f.balanced ? ` (Balanced: ${label(f.balanced)})` : ""}` },
                ...f.options.map((o) => ({
                  value: o.name,
                  label: o.label,
                  description: `Score ${o.score.toFixed(2)} · ${size(o.bytes)}${o.bigger ? " · bigger than Balanced's" : ""}${o.fits ? "" : " · too large for this Mac"}`,
                  textValue: o.label,
                })),
              ];
              return (
                <li key={f.feature} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-2">
                  <div className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
                    <p className="text-ui text-fg">{f.label}</p>
                    <p className="text-meta text-fg-2">{f.model ? `On ${label(f.model)}` : "Cloud AI for now"}</p>
                    {warnings[f.feature] ? (
                      <p role="status" className="text-meta text-amber">
                        {warnings[f.feature]}
                      </p>
                    ) : null}
                  </div>
                  {can && f.options.length ? (
                    <Select
                      className="w-64"
                      size="sm"
                      aria-label={`Model for ${f.label}`}
                      options={options}
                      value={f.override ?? ""}
                      disabled={busy === `override:${f.feature}`}
                      onValueChange={async (v) => {
                        const out = await post("override", { feature: f.feature, model: v || null }, `override:${f.feature}`);
                        const w = out && typeof out.warning === "string" ? out.warning : null;
                        setWarnings((cur) => {
                          const next = { ...cur };
                          if (w) next[f.feature] = w;
                          else delete next[f.feature];
                          return next;
                        });
                      }}
                    />
                  ) : (
                    <span className="text-meta text-fg-2">{f.override ? `Set to ${label(f.override)}` : f.model ? label(f.model) : "Cloud"}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </Disclosure>
        {settings}
      </section>
    </div>
  );
}
