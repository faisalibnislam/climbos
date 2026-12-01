// @vitest-environment jsdom
// Push-to-talk: the model downloads on first use (after the person says so), a press starts and a second press
// stops, the words so far show while talking, and the final text goes into the box (never sent on its own).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const recorder = { sampleRate: 48_000, chunks: () => [new Float32Array(48_000)], stop: vi.fn(() => [new Float32Array(96_000)]) };
vi.mock("@/lib/assistant/voice", async (orig) => {
  const real = await orig<typeof import("@/lib/assistant/voice")>();
  return { ...real, startRecording: vi.fn(async () => recorder) };
});

import { VoiceButton } from "./voice-button";

afterEach(() => cleanup());

function api(installed: boolean) {
  const calls: { path: string; body: unknown }[] = [];
  const fn = vi.fn(async (path: string, body?: unknown) => {
    calls.push({ path, body });
    if (path === "/__climbos/models/voice") return { available: true, installed, download: null, size: 670_619_706, error: null };
    if (path === "/__climbos/models/voice/install") return { available: true, installed: false, download: { received: 0, total: 670_619_706 }, size: 670_619_706, error: null };
    if (path === "/__climbos/models/voice/transcribe") return { text: (body as { partial: boolean }).partial ? "find dentists" : "Find dentists in Austin", ms: 200, audioMs: 2000 };
    throw new Error(path);
  });
  return { fn: fn as never, calls };
}

describe("VoiceButton", () => {
  it("offers the on-device model first and downloads it only when asked", async () => {
    const a = api(false);
    render(<VoiceButton api={a.fn} onPartial={() => undefined} onFinal={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: /Talk to the assistant/ }), { detail: 0 });
    expect(await screen.findByText("Voice needs a speech model on this Mac (671 MB, once).")).toBeTruthy();
    expect(a.calls.some((c) => c.path.endsWith("/install"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(await screen.findByRole("progressbar", { name: "Downloading the speech model" })).toBeTruthy();
    expect(a.calls.some((c) => c.path.endsWith("/install"))).toBe(true);
  });

  it("press to start, press to stop: partial text while talking, final text into the box, audio only to this Mac's engine", async () => {
    const a = api(true);
    const onPartial = vi.fn();
    const onFinal = vi.fn();
    render(<VoiceButton api={a.fn} onPartial={onPartial} onFinal={onFinal} />);
    const mic = screen.getByRole("button", { name: /Talk to the assistant/ });
    fireEvent.click(mic, { detail: 0 });
    await waitFor(() => expect(screen.getByRole("button", { name: "Stop and use what you said" }).getAttribute("aria-pressed")).toBe("true"));
    await act(async () => new Promise((r) => setTimeout(r, 1150)));
    expect(onPartial).toHaveBeenCalledWith("find dentists");
    fireEvent.click(screen.getByRole("button", { name: "Stop and use what you said" }), { detail: 0 });
    await waitFor(() => expect(onFinal).toHaveBeenCalledWith("Find dentists in Austin"));
    expect(recorder.stop).toHaveBeenCalled();
    const sent = a.calls.filter((c) => c.path === "/__climbos/models/voice/transcribe").map((c) => c.body as { audio: string; partial: boolean });
    expect(sent.at(-1)!.partial).toBe(false);
    // 2 s at 48 kHz in, 16 kHz PCM16 out: 32,000 samples, 64,000 bytes.
    expect(atob(sent.at(-1)!.audio).length).toBe(64_000);
    expect(a.calls.every((c) => c.path.startsWith("/__climbos/models/voice"))).toBe(true);
  });
});
