// What is said in a video, written out by whisper.cpp on this machine: no other service hears it. The Dockerfile puts the program and its model in the image.
// Without them, as on a Mac, nothing is written out and the test goes on as before.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cuesOf, type Cue } from "@climbos/scenes";

const LIMIT = 90_000;
/** A sound and no words, as whisper writes them: [Music], (applause), *laughs*, ♪. */
const SOUND = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫]/gu;

/** Whether this machine can write out what is said. */
export const hears = (bin = process.env.WHISPER_BIN, model = process.env.WHISPER_MODEL): boolean => !!bin && !!model && existsSync(bin) && existsSync(model);

/** The words in a WAV with their times, or null: no program here, no words, a program that failed or one that took longer than `limit` milliseconds. Throws only the signal's reason. */
export async function speech(wav: Uint8Array, o: { bin?: string; model?: string; signal?: AbortSignal; seconds?: number; limit?: number } = {}): Promise<Cue[] | null> {
  const bin = o.bin ?? process.env.WHISPER_BIN, model = o.model ?? process.env.WHISPER_MODEL, limit = o.limit ?? LIMIT;
  o.signal?.throwIfAborted();
  if (!hears(bin, model) || limit <= 0) return null;
  // Its owner alone can read it, and it is gone when this ends.
  const folder = await mkdtemp(join(tmpdir(), "climbos-speech-"));
  try {
    await writeFile(join(folder, "in.wav"), wav, { mode: 0o600 });
    // Short lines: a caption holds 200 characters at most, and each still should show the words of its own moment.
    await new Promise<void>((ok, no) => {
      execFile(bin!, ["-m", model!, "-f", "in.wav", "-osrt", "-of", "out", "-l", "auto", "-t", "2", "-np", "-sns", "-ml", "80", "-sow"],
        { cwd: folder, timeout: limit, killSignal: "SIGKILL", maxBuffer: 4_000_000, signal: o.signal, env: { PATH: "/usr/bin:/bin", /* So that it can be ended with the test that started it (crew.ts). */ CLIMBOS_TEST: process.env.CLIMBOS_TEST } }, (e) => (e ? no(e) : ok()));
    });
    const cues = cuesOf(await readFile(join(folder, "out.srt"), "utf8"), o.seconds ?? 60)
      .map((c) => ({ ...c, text: c.text.replace(SOUND, " ").replace(/\s+/g, " ").trim() })).filter((c) => /[\p{L}\p{N}]/u.test(c.text));
    return cues.length ? cues : null;
  } catch (e) {
    o.signal?.throwIfAborted();
    // The message may quote the video, so only the kind of failure is written down.
    console.error("speech", (e as { killed?: boolean }).killed ? "took too long" : ((e as { code?: unknown }).code ?? "failed"));
    return null;
  } finally { await rm(folder, { recursive: true, force: true }).catch(() => {}); }
}
