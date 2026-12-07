import { useState } from "react";
import type { LaunchProgress } from "../engine/protocol";
import { request } from "./engine-client";

// The sign-in screen: one Sign in with Google button. Only Google accounts an
// Owner or Admin invited in Settings › Team get in. While the browser is out
// at Google it shows a progress bar with what's happening and a Cancel; the
// engine's launch steps carry the outcome (engine/account/account.ts).

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export function SignIn({ progress }: { progress: LaunchProgress }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const busy = progress.step === "signing_in";

  const start = async () => {
    setProblem(null);
    setAsked(true);
    try {
      await request("auth.google");
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setAsked(false);
    }
  };
  const cancel = () => void request("auth.cancel").catch(() => {});

  const primary = "inline-flex h-10 w-full items-center justify-center gap-2.5 rounded-control border border-line-2 bg-surface text-ui font-medium text-fg hover:bg-hover disabled:opacity-60";

  // Removed from the team (a signed notice from an Owner or Admin): what happened, then signing in to another team.
  if (progress.removed && !busy) {
    const r = progress.removed;
    return (
      <Card title={r.title} subtitle={r.erased ? "The team's data was erased from this Mac." : "Erasing the team's data on this Mac."}>
        <p className="mt-3 text-ui leading-relaxed text-fg-2" role="status">
          {r.detail}
        </p>
        <button type="button" disabled={asked || !r.erased} onClick={() => void start()} className={`${primary} mt-5`}>
          <GoogleMark />
          Sign in to another team
        </button>
        {problem && <p className="mt-3 text-meta text-red">{problem}</p>}
      </Card>
    );
  }

  if (progress.notInvited && !busy) {
    return (
      <Card title="You need an invite to sign in" subtitle={`Ask your climbOS admin to invite ${progress.notInvited}.`}>
        <button type="button" disabled={asked} onClick={() => void start()} className={`${primary} mt-5`}>
          <GoogleMark />
          Use a different Google account
        </button>
        {problem && <p className="mt-3 text-meta text-red">{problem}</p>}
      </Card>
    );
  }

  return (
    <Card title="Welcome to climbOS" subtitle="Sign in with the Google account your team invited.">
      {busy ? (
        <>
          <div className="mt-5 h-1.5 overflow-hidden rounded-full bg-line-2" role="progressbar" aria-label="Signing in">
            <div className="h-full w-2/5 animate-[launch-slide_1.2s_ease-in-out_infinite] rounded-full bg-pine" />
          </div>
          <p className="mt-2 text-meta text-fg-2" aria-live="polite">
            {progress.detail ?? "Signing in"}
          </p>
          <button type="button" onClick={cancel} className="mt-4 inline-flex h-8 items-center rounded-control px-3 text-ui text-fg-2 hover:bg-hover hover:text-fg">
            Cancel
          </button>
        </>
      ) : (
        <>
          <button type="button" disabled={asked} onClick={() => void start()} className={`${primary} mt-5`}>
            <GoogleMark />
            Sign in with Google
          </button>
          {progress.notice && (
            <p className="mt-3 text-meta text-fg-2" role="status">
              {progress.notice}
            </p>
          )}
          {problem && <p className="mt-3 text-meta text-red">{problem}</p>}
        </>
      )}
    </Card>
  );
}

function Card({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center bg-shell">
      <div className="w-96 rounded-panel border border-line bg-surface p-6 shadow-sm">
        <p className="text-title text-fg">{title}</p>
        <p className="mt-1 text-meta text-fg-2">{subtitle}</p>
        {children}
      </div>
    </div>
  );
}
