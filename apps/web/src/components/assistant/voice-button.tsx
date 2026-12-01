"use client";

// Push-to-talk for the assistant, in the Mac app (lib/assistant/voice.ts):
// hold to talk, or press once to start and again to stop. The on-device
// speech model downloads on first use (with a bar and a checksum) and is let
// go by the app when idle. Audio never leaves this Mac.

import { useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/styles";
import { Tooltip } from "@/components/ui/tooltip";
import { ProgressBar } from "@/components/progress";
import { installVoice, startRecording, toPcm16, transcribe, voiceStatus, type Recorder, type VoiceStatus } from "@/lib/assistant/voice";
import { IconMic } from "@/components/icons";

type Api = <T>(path: `/__climbos/${string}`, body?: unknown) => Promise<T>;

const HOLD_MS = 300;
const PARTIAL_EVERY_MS = 1000;

export function VoiceButton({ disabled, onPartial, onFinal, api: apiProp }: { disabled?: boolean; onPartial: (t: string | null) => void; onFinal: (t: string) => void; api?: Api }) {
  const [state, setState] = useState<"idle" | "recording" | "working">("idle");
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offer, setOffer] = useState(false);
  const rec = useRef<Recorder | null>(null);
  const pressedAt = useRef(0);
  const holding = useRef(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const busyPartial = useRef(false);
  const apiRef = useRef<Api | null>(apiProp ?? null);

  const api = async (): Promise<Api> => {
    if (!apiRef.current) apiRef.current = (await import("@/desktop/data/engine")).engineApi as Api;
    return apiRef.current;
  };

  // While the model downloads, follow its progress.
  useEffect(() => {
    if (!status?.download) return;
    const t = setInterval(async () => {
      try {
        const s = await voiceStatus(await api());
        setStatus(s);
        if (s.error) setError(s.error);
      } catch {
        // Try again next tick.
      }
    }, 500);
    return () => clearInterval(t);
  }, [status?.download]);

  useEffect(() => () => stopTimer(), []);

  function stopTimer() {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }

  async function begin() {
    setError(null);
    const a = await api();
    let s: VoiceStatus;
    try {
      s = await voiceStatus(a);
    } catch {
      setError("Voice input isn't available in this version of the app.");
      return;
    }
    setStatus(s);
    if (!s.available) {
      setError(s.error ?? "Voice input isn't available on this Mac.");
      return;
    }
    if (!s.installed) {
      setOffer(true);
      return;
    }
    try {
      rec.current = await startRecording();
    } catch {
      setError("climbOS can't use the microphone. Allow it in System Settings › Privacy & Security › Microphone.");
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
      setError(e instanceof Error && e.message ? e.message : "The speech model couldn't read that. Try again.");
    } finally {
      setState("idle");
    }
  }

  const label = state === "recording" ? "Stop and use what you said" : state === "working" ? "Writing down what you said" : "Talk to the assistant (hold, or press to start and stop)";

  return (
    <div className="relative">
      <Tooltip content={label} className="inline-flex">
      <button
        type="button"
        aria-label={label}
        aria-pressed={state === "recording"}
        disabled={disabled || state === "working" || Boolean(status?.download)}
        className={buttonClass(state === "recording" ? "primary" : "ghost", "sm", "size-8 px-0")}
        onPointerDown={(e) => {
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
        }}
        onPointerUp={() => {
          holding.current = false;
          // A hold ends on release; a short press keeps listening until the next press.
          if (rec.current && Date.now() - pressedAt.current >= HOLD_MS) void finish();
        }}
        onClick={(e) => {
          // Keyboard (Enter or Space): press to start, press again to stop.
          if (e.detail !== 0) return;
          if (rec.current) void finish();
          else if (state === "idle") void begin();
        }}
      >
        <IconMic />
      </button>
      </Tooltip>
      {offer || status?.download || error ? (
        <div className="absolute bottom-10 left-0 z-10 flex w-72 flex-col gap-2 rounded-card border border-line bg-surface p-3 shadow-md" role="status">
          {status?.download ? (
            <>
              <ProgressBar label="Downloading the speech model" percent={status.download.total ? (status.download.received / status.download.total) * 100 : null} />
              <p className="text-caption text-fg">Downloading the speech model</p>
              <p className="text-caption text-fg-2">
                {mb(status.download.received)} of {mb(status.download.total)}. It runs on this Mac only; your voice never leaves it.
              </p>
            </>
          ) : offer ? (
            <>
              <p className="text-ui text-fg">Voice needs a speech model on this Mac ({mb(status?.size ?? 0)}, once).</p>
              <p className="text-caption text-fg-2">Parakeet runs on this Mac only: your voice never leaves it, and only the words go into the chat.</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={buttonClass("primary", "sm")}
                  onClick={async () => {
                    setOffer(false);
                    try {
                      setStatus(await installVoice(await api()));
                    } catch (e) {
                      setError(e instanceof Error ? e.message : "The download didn't start.");
                    }
                  }}
                >
                  Download
                </button>
                <button type="button" className={buttonClass("secondary", "sm")} onClick={() => setOffer(false)}>
                  Not now
                </button>
              </div>
            </>
          ) : (
            <div className="flex items-start gap-2">
              <p className="min-w-0 flex-1 text-caption text-fg">{error}</p>
              <button type="button" className={buttonClass("ghost", "sm", "px-1.5")} onClick={() => setError(null)} aria-label="Dismiss">
                OK
              </button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

const mb = (b: number) => `${Math.max(1, Math.round(b / 1_000_000)).toLocaleString("en-GB")} MB`;
