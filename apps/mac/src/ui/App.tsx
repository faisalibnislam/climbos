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
  if (progress.step === "needs_team" && !error) return <TeamChoice />;
  if (!showLaunch && !error) return <div className="h-full bg-shell" />;
  return <LaunchScreen progress={progress} error={error} onRetry={retry} />;
}

/** First launch: start a new team on this Mac, or join the team of a Mac on this network with its pairing code. */
function TeamChoice() {
  const [mode, setMode] = useState<"choose" | "join">("choose");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async (method: string, params?: unknown) => {
    setBusy(true);
    setProblem(null);
    try {
      await request(method, params);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const button = "inline-flex h-10 w-full items-center justify-center rounded-control text-ui font-medium disabled:opacity-60";
  return (
    <div className="flex h-full items-center justify-center bg-shell">
      <div className="w-96 rounded-panel border border-line bg-surface p-6 shadow-sm">
        <p className="text-title text-fg">Welcome to climbOS</p>
        {mode === "choose" ? (
          <>
            <p className="mt-1 text-meta text-fg-2">Is this the first Mac in your team, or are you joining teammates who already use climbOS?</p>
            <button type="button" disabled={busy} onClick={() => void run("team.start")} className={`${button} mt-5 bg-lime text-lime-ink hover:bg-lime-hover`}>
              Start a new team
            </button>
            <button type="button" disabled={busy} onClick={() => setMode("join")} className={`${button} mt-2 border border-line-2 bg-surface text-fg hover:bg-hover`}>
              Join my team
            </button>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run("team.join", { code });
            }}
          >
            <p className="mt-1 text-meta text-fg-2">On a teammate's Mac, an owner opens Admin › Devices and chooses Add a Mac. Enter the code it shows. Both Macs must be on the same network.</p>
            <label className="mt-4 block text-ui text-fg">
              Pairing code
              <input
                className="mt-1 h-10 w-full rounded-control border border-line-2 bg-surface px-3 font-mono text-body tracking-widest text-fg uppercase outline-none focus:border-pine"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="XXXX-XXXX"
                autoFocus
              />
            </label>
            <button type="submit" disabled={busy || code.replace(/[^a-z0-9]/gi, "").length < 8} className={`${button} mt-5 bg-lime text-lime-ink hover:bg-lime-hover`}>
              {busy ? "Joining…" : "Join"}
            </button>
            <button type="button" disabled={busy} onClick={() => setMode("choose")} className="mt-2 h-8 w-full text-meta text-fg-2 hover:text-fg">
              Back
            </button>
          </form>
        )}
        {problem && <p className="mt-3 text-meta text-red">{problem}</p>}
        {busy && (
          <div className="mt-3 h-1 overflow-hidden rounded-full bg-line-2" role="progressbar" aria-label="Working">
            <div className="h-full w-2/5 animate-[launch-slide_1.2s_ease-in-out_infinite] rounded-full bg-pine" />
          </div>
        )}
      </div>
    </div>
  );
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
