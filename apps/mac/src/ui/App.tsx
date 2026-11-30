import { useCallback, useEffect, useState } from "react";
import type { EngineStatus, LaunchStep, SyncState } from "../engine/protocol";
import { onEngineEvent, onEngineExit, request, restartEngine, startEngineClient } from "./engine-client";
import { LaunchScreen } from "./LaunchScreen";
import { SyncIndicator } from "./SyncIndicator";

const LAUNCH_SCREEN_AFTER_MS = 400;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function App() {
  const [step, setStep] = useState<LaunchStep>("starting");
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [sync, setSync] = useState<SyncState>({ kind: "not_set_up", pending: 0 });
  const [stopped, setStopped] = useState(false);
  const [showLaunch, setShowLaunch] = useState(false);

  const refresh = useCallback(() => {
    request<EngineStatus>("status").then(setStatus, () => {});
  }, []);

  useEffect(() => {
    startEngineClient();
    const offEvent = onEngineEvent((e) => {
      if (e.event === "launch") setStep(e.step);
      if (e.event === "ready") {
        setStep("ready");
        setStatus(e.status);
        setStopped(false);
      }
      if (e.event === "sync") setSync(e.state);
    });
    const offExit = onEngineExit(() => setStopped(true));
    // The engine may have become ready before this page loaded.
    request<EngineStatus>("status").then(
      (s) => {
        setStatus(s);
        setStep("ready");
        request<SyncState>("sync.state").then(setSync, () => {});
      },
      () => {},
    );
    const t = setTimeout(() => setShowLaunch(true), LAUNCH_SCREEN_AFTER_MS);
    return () => {
      offEvent();
      offExit();
      clearTimeout(t);
    };
  }, []);

  const retryLaunch = () => {
    setStopped(false);
    setStep("starting");
    void restartEngine();
  };

  if (step !== "ready" || stopped) {
    return showLaunch || stopped ? <LaunchScreen step={step} stopped={stopped} onRetry={retryLaunch} /> : <div className="h-full bg-shell" />;
  }

  return (
    <div className="flex h-full bg-shell">
      <aside className="flex w-60 shrink-0 flex-col bg-sidebar">
        {/* Room for the window buttons; dragging here moves the window. */}
        <div data-tauri-drag-region className="h-12 shrink-0" />
        <div className="px-4 pb-3 text-title text-fg">climbOS</div>
        <nav aria-label="Main" className="flex flex-col gap-0.5 px-2">
          <a aria-current="page" className="flex h-8 items-center rounded-control bg-hover px-2 text-ui text-fg">
            Overview
          </a>
        </nav>
        <div className="mt-auto border-t border-line p-2">
          <SyncIndicator
            state={sync}
            status={status}
            onRetry={() => {
              request<SyncState>("sync.retry").then(setSync, () => {});
            }}
          />
        </div>
      </aside>
      <main className="m-2 ml-0 flex-1 overflow-auto rounded-panel border border-line bg-surface">
        <div data-tauri-drag-region className="h-10" />
        <div className="mx-auto max-w-3xl px-8 pb-10">
          <h1 className="text-page-title text-fg">Overview</h1>
          <p className="mt-1 text-body text-fg-2">climbOS for Mac is being built; areas appear here as they're ported.</p>
          <section className="mt-6 rounded-card border border-line bg-surface-2 p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-section-title text-fg">This Mac</h2>
              <button type="button" onClick={refresh} className="h-7 rounded-control px-2 text-meta text-fg-2 hover:bg-hover hover:text-fg">
                Refresh
              </button>
            </div>
            {status && (
              <dl className="mt-3 grid grid-cols-[10rem_1fr] gap-y-2 text-ui">
                <dt className="text-fg-2">Version</dt>
                <dd className="selectable text-fg">{status.version}</dd>
                <dt className="text-fg-2">Data folder</dt>
                <dd className="selectable truncate font-mono text-code text-fg">{status.dataDir}</dd>
                <dt className="text-fg-2">Database</dt>
                <dd className="text-fg tabular-nums">{formatBytes(status.databaseBytes)}</dd>
                <dt className="text-fg-2">Changes waiting</dt>
                <dd className="text-fg tabular-nums">{status.pendingChanges.toLocaleString("en-US")}</dd>
                <dt className="text-fg-2">Helpers running</dt>
                <dd className="text-fg tabular-nums">{status.helpers.length}</dd>
              </dl>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
