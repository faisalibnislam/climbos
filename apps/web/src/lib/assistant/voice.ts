// Voice input for the assistant, on this Mac only (owner decision
// 2026-12-01): the microphone is read in the window, the audio goes to the
// app's own engine on this computer, which hands it to the shell's on-device
// speech model (NVIDIA Parakeet TDT 0.6B v3 through ONNX Runtime,
// src-tauri/src/models/speech.rs). Audio never leaves the Mac; only the text
// goes into the chat box, and only when the person sends it.
//
// Push to talk: hold the mic button (or press it once to start and again to
// stop). While talking, the words so far are transcribed about once a second
// (live partial text); letting go transcribes the whole clip.
//
//   GET  /__climbos/models/voice            → VoiceStatus
//   POST /__climbos/models/voice/install    → VoiceStatus (download starts ahead of background work; progress in
//                                             `download`, or `queued` while someone else's download goes first)
//   POST /__climbos/models/voice/cancel     → VoiceStatus (stopped; it resumes where it stopped next time)
//   POST /__climbos/models/voice/transcribe { audio: base64 16 kHz mono PCM16, partial } → { text, ms, audioMs }

/** A download's pace: speed over the last ~10 s, time left at it, and whether it stays slow. */
export type VoicePace = { bytesPerSecond?: number | null; secondsLeft?: number | null; slow?: boolean };

export type VoiceStatus = {
  available: boolean;
  installed: boolean;
  /** While the model downloads: bytes so far and in all, with its pace. */
  download: ({ received: number; total: number } & VoicePace) | null;
  /** While it waits behind a download someone else asked for: its place (1 = next) and that download (null while a background one steps aside). */
  queued?: { position: number; total: number; ahead: ({ label: string; received: number; total: number } & VoicePace) | null } | null;
  /** The download's size before it starts, for the "Download (640 MB)" button. */
  size: number;
  error: string | null;
};

export const SAMPLE_RATE = 16_000;
/** Longest clip: Parakeet reads up to about 24 minutes, but chat messages are short; this keeps memory small. */
export const MAX_SECONDS = 120;

type Api = <T>(path: `/__climbos/${string}`, body?: unknown) => Promise<T>;

export async function voiceStatus(api: Api): Promise<VoiceStatus> {
  return api<VoiceStatus>("/__climbos/models/voice");
}

export async function installVoice(api: Api): Promise<VoiceStatus> {
  return api<VoiceStatus>("/__climbos/models/voice/install", {});
}

export async function cancelVoiceDownload(api: Api): Promise<VoiceStatus> {
  return api<VoiceStatus>("/__climbos/models/voice/cancel", {});
}

export async function transcribe(api: Api, pcm: Int16Array, partial: boolean): Promise<{ text: string; ms: number; audioMs: number }> {
  return api("/__climbos/models/voice/transcribe", { audio: toBase64(pcm), partial });
}

/** Little-endian PCM16 as base64 (no Node Buffer in the window). */
export function toBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Float samples at `from` Hz to 16 kHz PCM16 (averaging each output sample's span: a cheap low-pass). */
export function toPcm16(chunks: Float32Array[], from: number): Int16Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const input = new Float32Array(total);
  let o = 0;
  for (const c of chunks) {
    input.set(c, o);
    o += c.length;
  }
  const ratio = from / SAMPLE_RATE;
  const n = Math.floor(total / ratio);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.max(a + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = a; j < b && j < total; j++) sum += input[j]!;
    const v = Math.max(-1, Math.min(1, sum / (b - a)));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return out;
}

export type Recorder = { stop(): Float32Array[]; sampleRate: number; chunks: () => Float32Array[] };

/** Starts the microphone. Only the window's own audio context reads it; nothing is sent anywhere by this. */
export async function startRecording(): Promise<Recorder> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const Ctx = (window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext) as typeof AudioContext;
  const ctx = new Ctx();
  const source = ctx.createMediaStreamSource(stream);
  // ScriptProcessor works in every WebKit; the work per buffer is a copy.
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  const max = MAX_SECONDS * ctx.sampleRate;
  let length = 0;
  proc.onaudioprocess = (e) => {
    if (length >= max) return;
    const c = new Float32Array(e.inputBuffer.getChannelData(0));
    chunks.push(c);
    length += c.length;
  };
  source.connect(proc);
  proc.connect(ctx.destination);
  return {
    sampleRate: ctx.sampleRate,
    chunks: () => chunks.slice(),
    stop() {
      proc.disconnect();
      source.disconnect();
      for (const t of stream.getTracks()) t.stop();
      void ctx.close();
      return chunks;
    },
  };
}
