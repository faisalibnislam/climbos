"use client";

// Push-to-talk for the assistant, in the Mac app (lib/assistant/voice.ts):
// hold to talk, or press once to start and again to stop. The on-device
// speech model downloads on first use, after the person says so: the download
// shows in the panel above the composer (VoiceNotice) with a bar, the bytes,
// the time left, a note when the connection is slow, and Cancel. It goes ahead
// of background downloads; behind another person's download it says so, with
// that one's progress. When it's in, the mic is simply ready: listening starts
// only on a fresh press, never by itself. Audio never leaves this Mac.

import { useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/styles";
import { Tooltip } from "@/components/ui/tooltip";
import { ProgressBar } from "@/components/progress";
import { cancelVoiceDownload, installVoice, startRecording, toPcm16, transcribe, voiceStatus, type Recorder, type VoicePace, type VoiceStatus } from "@/lib/assistant/voice";
import { IconMic } from "@/components/icons";

type Api = <T>(path: `/__climbos/${string}`, body?: unknown) => Promise<T>;

const HOLD_MS = 300;
const PARTIAL_EVERY_MS = 1000;
const POLL_MS = 500;
/** "The voice model is ready" stays this long, then goes on its own (no OK to press). */
const READY_NOTE_MS = 8000;

export type VoiceInput = ReturnType<typeof useVoiceInput>;

/** The mic's state, shared by the button (in the composer) and the notice (above it). */
export function useVoiceInput({ onPartial, onFinal, api: apiProp, enabled = true }: { onPartial: (t: string | null) => void; onFinal: (t: string) => void; api?: Api; enabled?: boolean }) {
  const [state, setState] = useState<"idle" | "recording" | "working">("idle");
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [error, setError] = useState<{ text: string; retry: boolean } | null>(null);
  const [offer, setOffer] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState<"download" | "cancel" | null>(null);
  const rec = useRef<Recorder | null>(null);
  const pressedAt = useRef(0);
  const holding = useRef(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const busyPartial = useRef(false);
  const apiRef = useRef<Api | null>(apiProp ?? null);
  const wasDownloading = useRef(false);

  const api = async (): Promise<Api> => {
    if (!apiRef.current) apiRef.current = (await import("@/desktop/data/engine")).engineApi as Api;
    return apiRef.current;
  };

  const downloading = Boolean(status?.download || status?.queued);

  // Opening the panel again shows a download already under way (or waiting).
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void (async () => {
      try {
        const s = await voiceStatus(await api());
        if (live && (s.download || s.queued)) setStatus(s);
      } catch {
        // Not the Mac app, or an older engine: the mic says so when pressed.
      }
    })();
    return () => {
      live = false;
    };
  }, [enabled]);

  // While it downloads or waits, follow it twice a second; when it's in, the mic is ready (no second click).
  useEffect(() => {
    if (!downloading) return;
    wasDownloading.current = true;
    const t = setInterval(async () => {
      try {
        const s = await voiceStatus(await api());
        if (!wasDownloading.current) return;
        setStatus(s);
        if (s.error) setError({ text: s.error, retry: true });
        if (s.installed) {
          wasDownloading.current = false;
          setReady(true);
        }
      } catch {
        // Try again next tick.
      }
    }, POLL_MS);
    return () => clearInterval(t);
  }, [downloading]);

  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => setReady(false), READY_NOTE_MS);
    return () => clearTimeout(t);
  }, [ready]);

  useEffect(() => () => stopTimer(), []);

  function stopTimer() {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }

  async function begin() {
    setError(null);
    setReady(false);
    const a = await api();
    let s: VoiceStatus;
    try {
      s = await voiceStatus(a);
    } catch {
      setError({ text: "Voice input isn't available in this version of the app.", retry: false });
      return;
    }
    setStatus(s);
    if (!s.available) {
      setError({ text: s.error ?? "Voice input isn't available on this Mac.", retry: false });
      return;
    }
    if (s.download || s.queued) return;
    if (!s.installed) {
      setOffer(true);
      return;
    }
    try {
      rec.current = await startRecording();
    } catch {
      setError({ text: "climbOS can't use the microphone. Allow it in System Settings › Privacy & Security › Microphone.", retry: false });
      return;
    }
    setState("recording");
    onPartial("");
    // Live partial text: the words so far, about once a second.
    timer.current = setInterval(async () => {
      const r = rec.current;
      if (!r || busyPartial.current) return;
      busyPartial.current = true;
      try {
        const out = await transcribe(a, toPcm16(r.chunks(), r.sampleRate), true);
        if (rec.current) onPartial(out.text);
      } catch {
        // A missed partial is fine; the final one counts.
      } finally {
        busyPartial.current = false;
      }
    }, PARTIAL_EVERY_MS);
  }

  async function finish() {
    const r = rec.current;
    rec.current = null;
    stopTimer();
    if (!r) return;
    const chunks = r.stop();
    setState("working");
    try {
      const pcm = toPcm16(chunks, r.sampleRate);
      const out = pcm.length < 16_000 * 0.2 ? { text: "" } : await transcribe(await api(), pcm, false);
      onFinal(out.text.trim());
    } catch (e) {
      onPartial(null);
      setError({ text: e instanceof Error && e.message ? e.message : "The speech model couldn't read that. Try again.", retry: false });
    } finally {
      setState("idle");
    }
  }

  async function download() {
    setOffer(false);
    setError(null);
    setBusy("download");
    try {
      const s = await installVoice(await api());
      setStatus(s);
      if (s.installed) setReady(true);
    } catch (e) {
      setError({ text: e instanceof Error && e.message ? e.message : "The download didn't start.", retry: true });
    } finally {
      setBusy(null);
    }
  }

  async function cancel() {
    setBusy("cancel");
    wasDownloading.current = false;
    try {
      const s = await cancelVoiceDownload(await api());
      setStatus({ ...s, download: null, queued: null });
    } catch (e) {
      setError({ text: e instanceof Error && e.message ? e.message : "The download didn't stop.", retry: false });
    } finally {
      setBusy(null);
    }
  }

  const press = {
    onPointerDown(e: React.PointerEvent) {
      if (e.button !== 0) return;
      // A press while talking stops (press to start, press to stop).
      if (rec.current) {
        void finish();
        return;
      }
      if (state !== "idle") return;
      pressedAt.current = Date.now();
      holding.current = true;
      void begin().then(() => {
        // Let go before the microphone was ready, after a hold: that was push-to-talk.
        if (rec.current && !holding.current && Date.now() - pressedAt.current >= HOLD_MS) void finish();
      });
    },
    onPointerUp() {
      holding.current = false;
      // A hold ends on release; a short press keeps listening until the next press.
      if (rec.current && Date.now() - pressedAt.current >= HOLD_MS) void finish();
    },
    onClick(e: React.MouseEvent) {
      // Keyboard (Enter or Space): press to start, press again to stop.
      if (e.detail !== 0) return;
      if (rec.current) void finish();
      else if (state === "idle") void begin();
    },
  };

  return {
    state,
    status,
    error,
    offer,
    ready,
    busy,
    downloading,
    press,
    download,
    cancel,
    notOffer: () => setOffer(false),
    dismissError: () => setError(null),
  };
}

/** The mic button in the composer. Disabled while its model downloads (the notice above says how far it is). */
export function VoiceButton({ voice, disabled }: { voice: VoiceInput; disabled?: boolean }) {
  const label =
    voice.state === "recording"
      ? "Stop and use what you said"
      : voice.state === "working"
        ? "Writing down what you said"
        : voice.downloading
          ? "The voice model is downloading"
          : "Talk to the assistant (hold, or press to start and stop)";
  return (
    <Tooltip content={label} className="inline-flex">
      <button
        type="button"
        aria-label={label}
        aria-pressed={voice.state === "recording"}
        disabled={disabled || voice.state === "working" || voice.downloading}
        className={buttonClass(voice.state === "recording" ? "primary" : "ghost", "sm", "size-8 px-0")}
        {...voice.press}
      >
        <IconMic />
      </button>
    </Tooltip>
  );
}

const MB = 1_000_000;
/** "120 of 670 MB", or "1.2 of 2.7 GB". */
export function ofSize(received: number, total: number): string {
  if (total >= 1e9) return `${(received / 1e9).toFixed(1)} of ${(total / 1e9).toFixed(1)} GB`;
  return `${Math.round(received / MB).toLocaleString("en-GB")} of ${Math.max(1, Math.round(total / MB)).toLocaleString("en-GB")} MB`;
}

const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / MB)).toLocaleString("en-GB")} MB`);

/** "about 2 min left" / "about 40 s left" / "almost done"; nothing until the speed is known. */
export function timeLeft(p: VoicePace): string | null {
  const s = p.secondsLeft;
  if (s === null || s === undefined || !Number.isFinite(s)) return null;
  if (s < 5) return "almost done";
  return s >= 90 ? `about ${Math.round(s / 60)} min left` : `about ${Math.round(s)} s left`;
}

const pct = (r: number, t: number) => (t > 0 ? Math.min(100, (100 * r) / t) : null);

/**
 * Above the composer: the offer to download the voice model, its download (bar, bytes, time left, slow note, Cancel),
 * the download it waits behind, "ready", or a problem. Inline in the panel, never a toast over the composer.
 */
export function VoiceNotice({ voice }: { voice: VoiceInput }) {
  const s = voice.status;
  const box = "flex flex-col gap-1.5 border-t border-line px-3 py-2";
  const cancel = (
    <button type="button" className={buttonClass("secondary", "sm")} onClick={() => void voice.cancel()} disabled={voice.busy === "cancel"}>
      {voice.busy === "cancel" ? "Stopping…" : "Cancel"}
    </button>
  );
  const privacy = <p className="text-caption text-fg-2">It runs on this Mac only; your voice never leaves it.</p>;

  if (voice.error) {
    return (
      <div className={box} role="alert">
        <p className="text-caption text-fg">{voice.error.text}</p>
        <div className="flex gap-2">
          {voice.error.retry ? (
            <button type="button" className={buttonClass("secondary", "sm")} onClick={() => void voice.download()}>
              Try again
            </button>
          ) : null}
          <button type="button" className={buttonClass("ghost", "sm")} onClick={voice.dismissError}>
            Dismiss
          </button>
        </div>
      </div>
    );
  }

  if (s?.download) {
    const d = s.download;
    const left = timeLeft(d);
    return (
      <div className={box} role="status" aria-live="polite">
        <ProgressBar label="Downloading the voice model" percent={pct(d.received, d.total)} />
        <div className="flex items-center gap-2">
          <p className="tnum min-w-0 flex-1 text-caption text-fg">
            Downloading the voice model · {ofSize(d.received, d.total)}
            {left ? ` · ${left}` : ""}
          </p>
          {cancel}
        </div>
        {d.slow ? <p className="text-caption text-amber">Slow connection: this may take a while. It keeps going if you close the panel.</p> : null}
        {privacy}
      </div>
    );
  }

  if (s?.queued) {
    const q = s.queued;
    const a = q.ahead;
    const left = a ? timeLeft(a) : null;
    return (
      <div className={box} role="status" aria-live="polite">
        <ProgressBar label={a ? `Downloading ${a.label} first` : "Starting the voice model download"} percent={a ? pct(a.received, a.total) : null} />
        <div className="flex items-center gap-2">
          <p className="tnum min-w-0 flex-1 text-caption text-fg">
            {a ? `Waiting for ${a.label}, which someone asked for first · ${ofSize(a.received, a.total)}${left ? ` · ${left}` : ""}` : "Starting the voice model download…"}
          </p>
          {cancel}
        </div>
        {a ? (
          <p className="text-caption text-fg-2">
            The voice model ({size(q.total)}) downloads {q.position === 1 ? "next" : `after ${q.position - 1} more`}. It runs on this Mac only; your voice never leaves it.
          </p>
        ) : (
          privacy
        )}
        {a?.slow ? <p className="text-caption text-amber">Slow connection: the download ahead is taking a while.</p> : null}
      </div>
    );
  }

  if (voice.offer) {
    return (
      <div className={box} role="status">
        <p className="text-ui text-fg">Voice needs a speech model on this Mac ({size(s?.size ?? 0)}, once).</p>
        <p className="text-caption text-fg-2">Parakeet runs on this Mac only: your voice never leaves it, and only the words go into the chat.</p>
        <div className="flex gap-2">
          <button type="button" className={buttonClass("primary", "sm")} onClick={() => void voice.download()} disabled={voice.busy === "download"}>
            {voice.busy === "download" ? "Starting…" : "Download"}
          </button>
          <button type="button" className={buttonClass("secondary", "sm")} onClick={voice.notOffer}>
            Not now
          </button>
        </div>
      </div>
    );
  }

  if (voice.ready) {
    return (
      <div className={box} role="status" aria-live="polite">
        <p className="text-caption text-fg">The voice model is ready. Press the mic to talk; your voice never leaves this Mac.</p>
      </div>
    );
  }

  return null;
}
