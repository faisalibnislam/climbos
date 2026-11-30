import { useCallback, useEffect, useRef, useState } from "react";
import type { LaunchProgress } from "../engine/protocol";
import { onEngineEvent, onEngineExit, request, restartEngine, startEngineClient } from "./engine-client";
import { LaunchScreen } from "./LaunchScreen";

// The window's first page: it follows the engine's start-up, asks once who's
// using this computer, then opens the web app (served by the engine on
// 127.0.0.1) already signed in. From then on the window shows the web app.

const LAUNCH_SCREEN_AFTER_MS = 400;

export function App() {
  const [progress, setProgress] = useState<LaunchProgress>({ step: "starting", detail: "Starting the engine" });
  const [error, setError] = useState<string | null>(null);
  const [showLaunch, setShowLaunch] = useState(false);
  const opening = useRef(false);

  const open = useCallback(async () => {
    if (opening.current) return;
    opening.current = true;
    try {
      const url = await request<string>("launch.url");
      window.location.replace(url);
    } catch (e) {
      opening.current = false;
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    startEngineClient();
    const offEvent = onEngineEvent((e) => {
      if (e.event === "launch") {
        const { event: _e, ...p } = e;
        setProgress(p);
        if (p.step === "ready") void open();
      }
      if (e.event === "ready") void open();
      if (e.event === "error") setError(e.message);
    });
    const offExit = onEngineExit(() => setError("climbOS's engine stopped. Your work is saved on this computer."));
    // The engine may already be further along than this page.
    request<LaunchProgress>("launch").then(
      (p) => {
        setProgress(p);
        if (p.step === "ready") void open();
      },
      () => {},
    );
    const t = setTimeout(() => setShowLaunch(true), LAUNCH_SCREEN_AFTER_MS);
    return () => {
      offEvent();
      offExit();
      clearTimeout(t);
    };
  }, [open]);

  const retry = () => {
    setError(null);
    opening.current = false;
    setProgress({ step: "starting", detail: "Restarting the engine" });
    void restartEngine();
  };

  if (progress.step === "needs_user" && !error) return <WhoIsThis />;
  if (!showLaunch && !error) return <div className="h-full bg-shell" />;
  return <LaunchScreen progress={progress} error={error} onRetry={retry} />;
}

function WhoIsThis() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await request("user.set", { name, email });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const input = "h-10 w-full rounded-control border border-line-2 bg-surface px-3 text-body text-fg outline-none focus:border-pine";
  return (
    <div className="flex h-full items-center justify-center bg-shell">
      <form onSubmit={submit} className="w-80 rounded-panel border border-line bg-surface p-6 shadow-sm">
        <p className="text-title text-fg">Welcome to climbOS</p>
        <p className="mt-1 text-meta text-fg-2">Who's using this computer? Your team sees this name on your work.</p>
        <label className="mt-4 block text-ui text-fg">
          Name
          <input className={`${input} mt-1`} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" autoFocus />
        </label>
        <label className="mt-3 block text-ui text-fg">
          Work email
          <input className={`${input} mt-1`} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" inputMode="email" />
        </label>
        {problem && <p className="mt-3 text-meta text-red">{problem}</p>}
        <button type="submit" disabled={busy} className="mt-5 inline-flex h-10 w-full items-center justify-center rounded-control bg-lime text-ui font-medium text-lime-ink hover:bg-lime-hover disabled:opacity-60">
          {busy ? "Opening climbOS…" : "Continue"}
        </button>
        {busy && (
          <div className="mt-3 h-1 overflow-hidden rounded-full bg-line-2" role="progressbar" aria-label="Opening climbOS">
            <div className="h-full w-2/5 animate-[launch-slide_1.2s_ease-in-out_infinite] rounded-full bg-pine" />
          </div>
        )}
      </form>
    </div>
  );
}
