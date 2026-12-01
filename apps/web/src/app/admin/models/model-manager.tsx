"use client";

import { useState } from "react";
// Direct imports, not the @/components/ui barrel (see admin/settings/setting-fields.tsx).
import { Button, Pill } from "@/components/ui";
import { Switch } from "@/components/ui/choices";
import { useConfirm } from "@/components/ui/confirm";
import { Select } from "@/components/ui/select";
import { ProgressBar } from "@/components/progress";
import { Tooltip } from "@/components/ui/tooltip";

// Admin › Local AI models, the model manager (Mac app only; docs/mac-architecture-plan.md stage 2b, "Model manager"):
// the catalogue on this Mac (status, version, size, memory, licence, last used, what each model runs and why), the
// work running now with its bar, auto-update and download pauses (autosaved), the model per feature with an Admin's
// override, update candidates, the switch history and every team Mac. The engine answers in GET /__climbos/models
// (`manager`) and the POSTs in apps/mac/src/engine/models/api.ts.

export type ManagerView = {
  tier: string;
  totalMemory: number;
  disk: { modelsBytes: number; freeBytes: number | null; minFreeBytes: number };
  loadedLlm: string | null;
  policy: { autoUpdate: boolean; pauseOnMetered: boolean; pauseOnBattery: boolean; overrides: Record<string, string> };
  canManage: boolean;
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
    status: "not_downloaded" | "downloading" | "checking" | "unverified" | "ready" | "update_available" | "failed";
    statusWhy: string | null;
    lastUsed: string | null;
    loaded: boolean;
    inUse: boolean;
    uses: { feature: string; label: string; why: string; score: number | null }[];
    rollback: { to: string; until: string } | null;
  }[];
  features: { feature: string; label: string; kind: string; model: string | null; why: string; balanced: string | null; override: string | null; options: { name: string; label: string; score: number; bytes: number; bigger: boolean; fits: boolean }[] }[];
  candidates: { key: string; kind: "update" | "new_model"; name: string; label: string; role: string; family: string; repo: string; licence: string; bytes: number; minTier: string; status: string; why: string; foundAt: string; updatedAt: string; version: string; needsApproval?: boolean }[];
  history: { id: string; at: string; kind: string; model: string; from: string | null; to: string; reason: string; by: string }[];
  team: { deviceId: string; name: string; thisMac: boolean; updatedAt: string | null; report: { tier: string; mode: string; autoUpdate: boolean; diskUsedMb: number; diskFreeGb: number | null; models: { name: string; version: string; status: string }[]; features: Record<string, string | null>; lastCheck: string | null; switches: number } | null }[] | null;
};

type Post = (path: string, body: object, what: string) => Promise<Record<string, unknown> | null>;

const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const tierText = (t: string) => t.replace("gb", " GB");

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

const STATUS: Record<ManagerView["models"][number]["status"], { label: string; tone: "good" | "neutral" | "warn" | "bad" | "info" }> = {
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

const ROLE: Record<string, string> = { llm: "Language model", embed: "Embeddings", entities: "Entities", speech: "Voice" };

/** What's running now, with its bar, what's happening and what's slow. */
function WorkBar({ work, download, onStop, stopping }: { work: ManagerView["work"]; download: { name: string; received: number; total: number; startedAt: number } | null; onStop?: () => void; stopping?: boolean }) {
  if (!work && !download) return null;
  const done = work ? work.done : download!.received;
  const total = work ? work.total : download!.total;
  const startedAt = work?.startedAt ?? download!.startedAt;
  const elapsed = (Date.now() - startedAt) / 1000;
  const isBytes = !work || work.kind === "download" || work.kind === "verify";
  const speed = isBytes && elapsed > 1 ? done / elapsed : 0;
  const left = speed > 0 ? Math.round((total - done) / speed) : null;
  const what = work ? work.what : `Downloading ${download!.name}`;
  const slow = work?.slow ?? (isBytes && speed > 0 && speed < 2e6 ? "The connection is slow; it resumes where it stopped if you leave" : null);
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3" aria-live="polite">
      <ProgressBar percent={total > 1 ? (100 * done) / total : null} label={what} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="tnum text-meta text-fg-2">
          {what}
          {isBytes && total > 1 ? `: ${size(done)} of ${size(total)}` : total > 1 ? ` (${done} of ${total})` : ""}
          {speed > 0 ? `, ${size(speed)}/s` : ""}
          {left !== null && left > 5 ? `, about ${left >= 90 ? `${Math.round(left / 60)} min` : `${left} s`} left` : ""}
        </p>
        {onStop && (!work || work.kind === "download") ? (
          <Button size="sm" variant="secondary" pending={stopping} onClick={onStop}>
            Stop
          </Button>
        ) : null}
      </div>
      {slow ? <p className="text-meta text-amber">{slow}</p> : null}
    </div>
  );
}

export function ModelManagerPanel({ m, download, post, busy }: { m: ManagerView; download: { name: string; received: number; total: number; startedAt: number; staging?: boolean } | null; post: Post; busy: string | null }) {
  const ask = useConfirm();
  const [warnings, setWarnings] = useState<Record<string, string>>({});
  const can = m.canManage;
  const downloading = Boolean(download);
  const ready = m.models.filter((x) => x.status !== "not_downloaded");
  const free = m.disk.freeBytes;

  return (
    <div className="flex flex-col divide-y divide-line">
      <section className="flex flex-wrap items-center justify-between gap-3 px-4 py-3" aria-labelledby="mm-summary">
        <div className="flex min-w-0 flex-1 basis-80 flex-col gap-0.5">
          <h3 id="mm-summary" className="text-ui font-medium text-fg">
            {ready.length} {ready.length === 1 ? "model on this Mac uses" : "models on this Mac use"} {size(m.disk.modelsBytes)}
          </h3>
          <p className="tnum truncate text-meta text-fg-2">
            {free !== null ? `${size(free)} free, at least ${size(m.disk.minFreeBytes)} kept free` : "Free space unknown"} · {tierText(m.tier)} tier · {m.loadedLlm ? `${m.models.find((x) => x.name === m.loadedLlm)?.label ?? m.loadedLlm} loaded` : "No language model loaded"}
          </p>
          <p className="tnum truncate text-meta text-fg-2">
            {m.lastCheck ? `Checked for updates ${ago(m.lastCheck.at)}${m.lastCheck.found ? `, ${m.lastCheck.found} new` : ""}` : "Not checked for updates yet"}
            {m.policy.autoUpdate && m.nextCheck ? ` · next check ${inTime(m.nextCheck)}` : m.policy.autoUpdate ? "" : " · automatic updates are off"}
          </p>
          {m.lastCheck?.error ? <p className="text-meta text-amber">{m.lastCheck.error}</p> : null}
        </div>
        {can ? (
          <Button size="sm" variant="secondary" pending={busy === "check"} disabled={m.work?.kind === "check"} onClick={() => void post("check", {}, "check")}>
            Check now
          </Button>
        ) : null}
      </section>

      <WorkBar work={m.work} download={m.work ? null : download} onStop={can && download ? () => void post("cancel", {}, "cancel") : undefined} stopping={busy === "cancel"} />

      <section className="flex flex-col gap-2 px-4 py-3" aria-labelledby="mm-policy">
        <h3 id="mm-policy" className="text-ui font-medium text-fg">
          Updates for the team
        </h3>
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
      </section>

      <section className="flex flex-col px-4 py-3" aria-labelledby="mm-catalogue">
        <h3 id="mm-catalogue" className="text-ui font-medium text-fg">
          Models on this Mac
        </h3>
        <ul className="flex flex-col divide-y divide-line">
          {m.models.map((x) => (
            <li key={x.name} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3" aria-label={x.label}>
              <div className="flex min-w-0 flex-1 basis-80 flex-col gap-0.5">
                <p className="flex flex-wrap items-center gap-2 text-ui font-medium text-fg">
                  {x.label}
                  <Pill tone={STATUS[x.status].tone}>{STATUS[x.status].label}</Pill>
                  {x.loaded ? <span className="text-meta font-normal text-fg-2">loaded</span> : null}
                </p>
                <p className="truncate text-meta text-fg-2">{x.purpose}</p>
                <p className="tnum text-meta text-fg-2">
                  {ROLE[x.role] ?? x.role} · {size(x.bytes)} on disk · about {size(x.memory)} memory · {x.licence} · {tierText(x.minTier)} Macs and up · last used {ago(x.lastUsed)}
                </p>
                <Tooltip content={x.version} className="flex min-w-0 max-w-full">
                  <p className="truncate font-mono text-caption text-fg-2">{x.version}</p>
                </Tooltip>
                {x.statusWhy ? <p className={`text-meta ${x.status === "failed" ? "text-red" : "text-fg-2"}`}>{x.statusWhy}</p> : null}
                {x.uses.length ? (
                  <ul className="mt-1 flex flex-col gap-0.5 text-meta text-fg-2">
                    {x.uses.map((u) => (
                      <li key={u.feature} className="tnum">
                        <span className="text-fg">{u.label}</span>
                        {u.score !== null ? ` · score ${u.score.toFixed(2)}` : ""} · {u.why}
                      </li>
                    ))}
                  </ul>
                ) : x.status === "not_downloaded" ? null : (
                  <p className="text-meta text-fg-2">No feature uses it on this Mac now.</p>
                )}
                {x.rollback ? (
                  <p className="text-meta text-fg-2">
                    Previous version ({x.rollback.to}) kept for one-click rollback until {new Date(x.rollback.until).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}.
                  </p>
                ) : null}
              </div>
              {can ? (
                <div className="flex flex-wrap items-center gap-2">
                  {x.status === "not_downloaded" || x.status === "failed" ? (
                    x.forThisMac ? (
                      <Button size="sm" variant="secondary" disabled={downloading} pending={busy === `install:${x.name}`} onClick={() => void post("install", { name: x.name }, `install:${x.name}`)}>
                        Download {size(x.bytes)}
                      </Button>
                    ) : (
                      <span className="text-meta text-fg-2">Too large for this Mac</span>
                    )
                  ) : null}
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
                  {x.rollback ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      pending={busy === `rollback:${x.name}`}
                      onClick={async () => {
                        const ok = await ask({ title: `Roll back ${x.label}?`, body: `Goes back to ${x.rollback!.to}. The new version isn't tried again.`, confirmLabel: "Roll back" });
                        if (ok) void post("rollback", { name: x.name }, `rollback:${x.name}`);
                      }}
                    >
                      Roll back
                    </Button>
                  ) : null}
                  {x.status !== "not_downloaded" && x.status !== "downloading" ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={x.inUse || m.work?.name === x.name}
                      pending={busy === `remove:${x.name}`}
                      onClick={async () => {
                        const ok = await ask({
                          title: `Remove ${x.label}?`,
                          body: `Frees ${size(x.bytes)}${x.uses.length ? `. ${x.uses.length === 1 ? "One feature" : `${x.uses.length} features`} then run${x.uses.length === 1 ? "s" : ""} on another model or the cloud` : ""} until it's downloaded again.`,
                          confirmLabel: "Remove",
                          destructive: true,
                        });
                        if (ok) void post("remove", { name: x.name }, `remove:${x.name}`);
                      }}
                    >
                      Remove
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-2 px-4 py-3" aria-labelledby="mm-features">
        <h3 id="mm-features" className="text-ui font-medium text-fg">
          Model per feature
        </h3>
        <p className="truncate text-meta text-fg-2">Each feature runs on the smallest model that passed its quality check, unless an Admin picks another.</p>
        <ul className="flex flex-col divide-y divide-line">
          {m.features.map((f) => {
            const choice = f.override ?? "";
            const options = [
              { value: "", label: `Mode's choice${f.balanced ? ` (Balanced: ${f.balanced})` : ""}` },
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
                  <p className="text-meta text-fg-2">{f.model ? f.why : `Not on this Mac: ${f.why}`}</p>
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
                    value={choice}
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
                  <span className="text-meta text-fg-2">{f.override ? `Set to ${f.override}` : f.model ?? "Cloud"}</span>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section className="flex flex-col gap-1 px-4 py-3" aria-labelledby="mm-updates">
        <h3 id="mm-updates" className="text-ui font-medium text-fg">
          New versions and models
        </h3>
        {m.candidates.length ? (
          <ul className="flex flex-col divide-y divide-line">
            {m.candidates.map((c) => (
              <li key={c.key} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2">
                <div className="flex min-w-0 flex-1 basis-80 flex-col gap-0.5">
                  <p className="flex flex-wrap items-center gap-2 text-ui text-fg">
                    {c.label}
                    {c.status === "passed" && (c.needsApproval || !m.policy.autoUpdate) ? <Pill tone="good">Ready to switch</Pill> : <Pill tone={CANDIDATE[c.status]?.tone ?? "neutral"}>{CANDIDATE[c.status]?.label ?? c.status}</Pill>}
                  </p>
                  <p className="tnum truncate text-meta text-fg-2">
                    {c.kind === "update" ? "New version" : `New ${c.family} model`} · {c.bytes ? size(c.bytes) : "size unknown"} · {c.licence} · found {ago(c.foundAt)} · <span className="font-mono">{c.version}</span>
                  </p>
                  <p className="text-meta text-fg-2">{c.why}</p>
                </div>
                {can && c.status === "passed" && (c.needsApproval || !m.policy.autoUpdate) ? (
                  <Button size="sm" pending={busy === `switch:${c.key}`} onClick={() => void post("switch", { key: c.key }, `switch:${c.key}`)}>
                    Switch
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-meta text-fg-2">Nothing new found yet. Hugging Face is checked at most once a day.</p>
        )}
      </section>

      <section className="flex flex-col gap-1 px-4 py-3" aria-labelledby="mm-history">
        <h3 id="mm-history" className="text-ui font-medium text-fg">
          Switches
        </h3>
        {m.history.length ? (
          <ul className="flex flex-col gap-1 text-meta text-fg-2">
            {m.history.map((h) => (
              <li key={h.id} className="tnum">
                <span className="text-fg">{new Date(h.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span> · {h.model}: {h.from ?? "—"} → {h.to} · {h.reason}
                {h.by === "auto" ? "" : " (by an Admin)"}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-meta text-fg-2">No model has switched on this Mac yet.</p>
        )}
      </section>

      {m.team ? (
        <section className="flex flex-col gap-1 px-4 py-3" aria-labelledby="mm-team">
          <h3 id="mm-team" className="text-ui font-medium text-fg">
            Team Macs
          </h3>
          <ul className="flex flex-col divide-y divide-line">
            {m.team.map((d) => {
              const r = d.report;
              const local = r ? Object.values(r.features).filter(Boolean).length : 0;
              const total = r ? Object.keys(r.features).length : 0;
              const updates = r?.models.filter((x) => x.status === "update_available").length ?? 0;
              const failed = r?.models.filter((x) => x.status === "failed").length ?? 0;
              return (
                <li key={d.deviceId} className="flex flex-col gap-0.5 py-2">
                  <p className="text-ui text-fg">
                    {d.name}
                    {d.thisMac ? <span className="text-meta text-fg-2"> · this Mac</span> : null}
                  </p>
                  {r ? (
                    <p className="tnum text-meta text-fg-2">
                      {tierText(r.tier)} · {r.models.length} {r.models.length === 1 ? "model" : "models"}, {(r.diskUsedMb / 1000).toFixed(1)} GB · {local} of {total} AI features local · {r.autoUpdate ? "auto-update on" : "auto-update off"} · checked {r.lastCheck ?? "never"}
                      {updates ? ` · ${updates} update${updates > 1 ? "s" : ""} waiting` : ""}
                      {failed ? ` · ${failed} failed` : ""}
                    </p>
                  ) : (
                    <p className="text-meta text-fg-2">Hasn&apos;t reported its models yet (it reports once it runs this version).</p>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
