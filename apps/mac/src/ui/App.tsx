import { useCallback, useEffect, useRef, useState } from "react";
import type { LaunchProgress } from "../engine/protocol";
import { onEngineEvent, onEngineExit, request, restartEngine, startEngineClient } from "./engine-client";
import { LaunchScreen } from "./LaunchScreen";
import { SignIn } from "./SignIn";

// The window's first page: it follows the engine's start-up, has the person
// sign in with Google (SignIn.tsx), then opens the web app (served by the
// engine on 127.0.0.1) already signed in. From then on the window shows the
// web app; signing out brings the window back here.

const LAUNCH_SCREEN_AFTER_MS = 400;
const ENGINE_STOPPED = "climbOS's engine stopped. Your work is saved on this computer.";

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
    const offExit = onEngineExit(() => setError(ENGINE_STOPPED));
    // The engine may already be further along than this page, or have stopped before it loaded (its error event
    // came before this page was listening): the answer carries the error then.
    request<LaunchProgress>("launch").then(
      (p) => {
        const { error: failed, ...rest } = p;
        setProgress(rest);
        if (failed) setError(failed);
        else if (p.step === "ready") void open();
      },
      // No engine to ask (it stopped before this page loaded, and its exit event came too early to be heard).
      () => setError(ENGINE_STOPPED),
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

  if ((progress.step === "needs_signin" || progress.step === "signing_in") && !error) return <SignIn progress={progress} />;
  if (!showLaunch && !error) return <div className="h-full bg-shell" />;
  return <LaunchScreen progress={progress} error={error} onRetry={retry} />;
}
