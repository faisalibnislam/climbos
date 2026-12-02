// @vitest-environment jsdom
// Push-to-talk: the model downloads on first use (after the person says so), inline above the composer with a bar,
// the bytes, the time left, a slow note and Cancel; behind someone else's download it says so with that one's
// progress; when it's in the mic is ready but never opens by itself. A press starts and a second press stops, the
// words so far show while talking, and the final text goes into the box (never sent on its own).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VoiceStatus } from "@/lib/assistant/voice";

const recorder = { sampleRate: 48_000, chunks: () => [new Float32Array(48_000)], stop: vi.fn(() => [new Float32Array(96_000)]) };
const startRecording = vi.fn(async () => recorder);
vi.mock("@/lib/assistant/voice", async (orig) => {
  const real = await orig<typeof import("@/lib/assistant/voice")>();
  return { ...real, startRecording: () => startRecording() };
});

import { useVoiceInput, VoiceButton, VoiceNotice } from "./voice-button";

afterEach(() => {
  cleanup();
  startRecording.mockClear();
});

const SIZE = 670_619_706;
const base: VoiceStatus = { available: true, installed: false, download: null, queued: null, size: SIZE, error: null };

/** An engine whose voice status the test changes as it goes. */
function engine(start: Partial<VoiceStatus> = {}, onInstall: Partial<VoiceStatus> = { download: { received: 0, total: SIZE } }) {
  let status: VoiceStatus = { ...base, ...start };
  const calls: { path: string; body: unknown }[] = [];
  let failInstall: string | null = null;
  const fn = vi.fn(async (path: string, body?: unknown) => {
    calls.push({ path, body });
    if (path === "/__climbos/models/voice") return status;
    if (path === "/__climbos/models/voice/install") {
      if (failInstall) throw new Error(failInstall);
      return (status = { ...status, ...onInstall });
    }
    if (path === "/__climbos/models/voice/cancel") return (status = { ...status, download: null, queued: null });
    if (path === "/__climbos/models/voice/transcribe") return { text: (body as { partial: boolean }).partial ? "find dentists" : "Find dentists in Austin", ms: 200, audioMs: 2000 };
    throw new Error(path);
  });
  return {
    fn: fn as never,
    calls,
    set: (s: Partial<VoiceStatus>) => (status = { ...status, ...s }),
    failInstall: (m: string) => (failInstall = m),
  };
}

function Harness({ api, onPartial = () => undefined, onFinal = () => undefined }: { api: never; onPartial?: (t: string | null) => void; onFinal?: (t: string) => void }) {
  const voice = useVoiceInput({ api, onPartial, onFinal });
  return (
    <div>
      <VoiceNotice voice={voice} />
      <VoiceButton voice={voice} />
    </div>
  );
}

const mic = () => screen.getByRole("button", { name: /Talk to the assistant|The voice model is downloading/ });

describe("VoiceButton and its notice above the composer", () => {
  it("offers the on-device model first, then shows its download inline with a bar, the bytes and the time left", async () => {
    const e = engine();
    render(<Harness api={e.fn} />);
    fireEvent.click(mic(), { detail: 0 });
    expect(await screen.findByText("Voice needs a speech model on this Mac (671 MB, once).")).toBeTruthy();
    expect(e.calls.some((c) => c.path.endsWith("/install"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(await screen.findByRole("progressbar", { name: "Downloading the voice model" })).toBeTruthy();
    expect(screen.getByText("Downloading the voice model · 0 of 671 MB")).toBeTruthy();
    expect(screen.getByText("It runs on this Mac only; your voice never leaves it.")).toBeTruthy();
    // Inline in the panel, not a toast over the composer.
    expect(document.querySelector(".absolute")).toBeNull();
    expect((mic() as HTMLButtonElement).disabled).toBe(true);
    // The engine moves on: bytes, time left, and a slow note when it stays slow.
    e.set({ download: { received: 120_000_000, total: SIZE, bytesPerSecond: 4_000_000, secondsLeft: 138, slow: false } });
    expect(await screen.findByText("Downloading the voice model · 120 of 671 MB · about 2 min left", undefined, { timeout: 2000 })).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Downloading the voice model" }).getAttribute("aria-valuenow")).toBe("18");
    e.set({ download: { received: 130_000_000, total: SIZE, bytesPerSecond: 200_000, secondsLeft: 2700, slow: true } });
    expect(await screen.findByText(/^Slow connection/, undefined, { timeout: 2000 })).toBeTruthy();
  });

  it("says when it waits behind someone else's download, with that one's progress", async () => {
    const e = engine({}, { queued: { position: 1, total: SIZE, ahead: { label: "Qwen3.5 4B", received: 1_200_000_000, total: 2_741_000_000, bytesPerSecond: 8e6, secondsLeft: 190, slow: false } } });
    render(<Harness api={e.fn} />);
    fireEvent.click(mic(), { detail: 0 });
    fireEvent.click(await screen.findByRole("button", { name: "Download" }));
    expect(await screen.findByText("Waiting for Qwen3.5 4B, which someone asked for first · 1.2 of 2.7 GB · about 3 min left")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Downloading Qwen3.5 4B first" }).getAttribute("aria-valuenow")).toBe("44");
    expect(screen.getByText(/The voice model \(671 MB\) downloads next/)).toBeTruthy();
  });

  it("stops the download with Cancel, and the mic is free again", async () => {
    const e = engine();
    render(<Harness api={e.fn} />);
    fireEvent.click(mic(), { detail: 0 });
    fireEvent.click(await screen.findByRole("button", { name: "Download" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull());
    expect(e.calls.some((c) => c.path === "/__climbos/models/voice/cancel")).toBe(true);
    expect((mic() as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows a download already under way when the panel opens again", async () => {
    const e = engine({ download: { received: 300_000_000, total: SIZE, secondsLeft: 40 } });
    render(<Harness api={e.fn} />);
    expect(await screen.findByText("Downloading the voice model · 300 of 671 MB · about 40 s left")).toBeTruthy();
  });

  it("is ready when the download is in, without a second click, and never opens the microphone by itself", async () => {
    const e = engine();
    render(<Harness api={e.fn} />);
    fireEvent.click(mic(), { detail: 0 });
    fireEvent.click(await screen.findByRole("button", { name: "Download" }));
    await screen.findByRole("progressbar");
    e.set({ installed: true, download: null });
    expect(await screen.findByText("The voice model is ready. Press the mic to talk; your voice never leaves this Mac.", undefined, { timeout: 2000 })).toBeTruthy();
    expect((mic() as HTMLButtonElement).disabled).toBe(false);
    await act(async () => new Promise((r) => setTimeout(r, 700)));
    expect(startRecording).not.toHaveBeenCalled();
    // A fresh press listens.
    fireEvent.click(mic(), { detail: 0 });
    await waitFor(() => expect(startRecording).toHaveBeenCalledTimes(1));
  });

  it("shows a failed download inline with Try again, never as a toast", async () => {
    const e = engine();
    e.failInstall("Parakeet TDT 0.6B v3 (speech) isn't downloaded: it keeps at least 10.0 GB free.");
    render(<Harness api={e.fn} />);
    fireEvent.click(mic(), { detail: 0 });
    fireEvent.click(await screen.findByRole("button", { name: "Download" }));
    expect((await screen.findByRole("alert")).textContent).toContain("keeps at least 10.0 GB free");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText(/is downloading; wait for it to finish/)).toBeNull();
  });

  it("press to start, press to stop: partial text while talking, final text into the box, audio only to this Mac's engine", async () => {
    const e = engine({ installed: true });
    const onPartial = vi.fn();
    const onFinal = vi.fn();
    render(<Harness api={e.fn} onPartial={onPartial} onFinal={onFinal} />);
    fireEvent.click(mic(), { detail: 0 });
    await waitFor(() => expect(screen.getByRole("button", { name: "Stop and use what you said" }).getAttribute("aria-pressed")).toBe("true"));
    await act(async () => new Promise((r) => setTimeout(r, 1150)));
    expect(onPartial).toHaveBeenCalledWith("find dentists");
    fireEvent.click(screen.getByRole("button", { name: "Stop and use what you said" }), { detail: 0 });
    await waitFor(() => expect(onFinal).toHaveBeenCalledWith("Find dentists in Austin"));
    expect(recorder.stop).toHaveBeenCalled();
    const sent = e.calls.filter((c) => c.path === "/__climbos/models/voice/transcribe").map((c) => c.body as { audio: string; partial: boolean });
    expect(sent.at(-1)!.partial).toBe(false);
    // 2 s at 48 kHz in, 16 kHz PCM16 out: 32,000 samples, 64,000 bytes.
    expect(atob(sent.at(-1)!.audio).length).toBe(64_000);
    expect(e.calls.every((c) => c.path.startsWith("/__climbos/models/voice"))).toBe(true);
  });
});
