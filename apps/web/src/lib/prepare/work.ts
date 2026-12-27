// The work behind media.ts, the same in its worker and on the page: one pass over the file for the copy, the scenes and the sound, and then the stills.
// The file is read piece by piece, so an hour of video needs little more memory than a minute.
// Mediabunny takes files apart and puts them together; the browser's own decoders and encoders do the rest. It is loaded only once somebody chooses a file.
import type { AudioSample, Conversion, InputAudioTrack, InputVideoTrack, OutputFormat, VideoSample } from "mediabunny";
import { clipsFor, copyOf, cutsIn, evenly, lowerRates, MOST_BYTES, MOST_SECONDS, ratesFor, stillsAt, type Rates } from "./cuts";
import { soundMeter } from "./measure";
import type { Measured, MediaKind } from "@climbos/engine/media";

/** Times are in seconds from where the film or the sound begins. Only a video has a size and stills. `missing` is there when the file plays but stops over two seconds before the length it was made with: `seconds` is what there is, and `missing.seconds` about how much isn't. */
export type Prepared = { seconds: number; missing?: { seconds: number }; width?: number; height?: number; stills: { at: number; jpeg: Blob }[]; clips: { from: number; to: number; blob: Blob; mime: string }[]; measured: Measured };
/** What the worker says to the page. */
export type MediaAnswer = { p: number; what: string } | { done: Prepared } | { refused: string | null; cause: string };
/** A refusal the person reads: what is wrong and what to do. */
export class CannotPrepare extends Error {}

const refuse = (why: string, cause?: unknown): never => { throw new CannotPrepare(why, { cause }); };
// Each is shown as it is.
const OLD = "This browser is too old to prepare video and sound, so update it, or use a newer Safari, Chrome or Edge on a computer.";
const LOST = "The part of climbOS that opens media files didn’t load, so check your connection and add the file again.";
const UNKNOWN = { video: "This kind of file can’t be opened here, so save the video as MP4, MOV or WebM and add that.", sound: "This kind of file can’t be opened here, so save the sound as MP3, M4A or WAV and add that." };
const PICTURE = "This browser can’t play this kind of video, so save it as MP4 with H.264, or use Safari, Chrome or Edge on a computer.", SOUND = "This browser can’t play the sound in this file, so save it with AAC or MP3 sound, or use Safari, Chrome or Edge on a computer.";
const NO_PICTURE = "There is no video in this file, only sound, so choose another file or test it as a song or podcast.", NO_SOUND = "There is no sound in this file, so choose another file or test it as a video.";
const LONG = `This file is over ${MOST_SECONDS / 60} minutes long, so add a shorter part of it.`, SHORT = "This file is under a second long, so choose a longer one.";
const HEAVY = "This video has too much detail to be made small enough here, so save a smaller copy, 480p for example, and add that.";
// Safari gives the same error for a file that is gone and for one that was replaced, and Chrome may give none, so this names all of it.
const GONE = "This file was deleted, moved or changed, so choose it again from where it is now.", DAMAGED = "This file is damaged or didn’t arrive whole, so save it again and add the new copy.";
export const HALFWAY = "Preparing this file stopped partway, so keep this page open and try again, or save the file as MP4 and add that.";

/** How a clip is packed. */
type Way = { mime: string; format: () => OutputFormat; video?: "avc" | "vp9" | "vp8"; audio: "aac" | "opus" };
/** The side of the small grey pictures that scenes are compared by. */
const SIDE = 32;
const SOUND_RATE = 48_000;
/** The longest a page that does the work itself is held up at a time, in milliseconds. A worker needs the pause too, to be told to stop. */
const BUSY = 12;

/** More than this must be missing before anyone is told. The end of a track is never exact, as sound and pictures come in blocks. */
const SPARE = 2;

/** Eight pieces of the file, from its first bytes to its last. A file that was replaced or changed while it was read has others, and some browsers read on in the new one as if nothing had happened. */
const marks = async (file: File) => { const piece = 65_536; return new Uint8Array(await new Blob(Array.from({ length: 8 }, (_, i) => { const at = Math.round((Math.max(0, file.size - piece) * i) / 7); return file.slice(at, at + piece); })).arrayBuffer()); };

/** Lets the page draw and answer clicks. A timer would do, but browsers slow timers to one a second in a tab nobody looks at. */
const breathe = () => new Promise<void>((done) => { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => { port1.close(); done(); }; port2.postMessage(0); });
const jpegOf = async (canvas: HTMLCanvasElement | OffscreenCanvas): Promise<Blob> => {
  const blob = "convertToBlob" in canvas ? await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 }) : await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.8));
  return blob ?? refuse(HALFWAY);
};

/** What `prepareMedia` promises, done right here. */
export async function prepareHere(file: File, want: { kind: MediaKind }, on: { progress(p: number, what: string): void; signal: AbortSignal }): Promise<Prepared> {
  const { signal } = on, film = want.kind === "video";
  signal.throwIfAborted();
  if ([typeof VideoDecoder, typeof VideoEncoder, typeof AudioDecoder, typeof AudioEncoder, typeof OffscreenCanvas].includes("undefined")) refuse(OLD);
  let furthest = 0, told = -1, saying = "", at = 0;
  // A clip that is made twice doesn't take the bar back. An hour has a few hundred thousand small steps, and nobody sees one of less than a five hundredth. But each second says that the work goes on, as media.ts gives up on a browser that falls silent.
  const progress = (p: number, what: string) => {
    furthest = Math.max(furthest, Math.min(1, p));
    if (signal.aborted || (furthest - told < 0.002 && what === saying && furthest < 1 && performance.now() - at < 1000)) return;
    told = furthest; saying = what; at = performance.now();
    on.progress(furthest, what);
  };
  const alive = () => progress(0, saying);
  progress(0, "Opening the file");
  const bunny = await import("mediabunny").catch((e) => refuse(LOST, e));
  signal.throwIfAborted();
  // Read again at the end, also when something went wrong: then a file that is gone or changed is the reason, whatever the decoder says.
  const { size, lastModified } = file, before = await marks(file).catch((e) => refuse(GONE, e));
  const unchanged = async () => {
    const now = await marks(file).catch((e) => refuse(GONE, e));
    if (file.size !== size || file.lastModified !== lastModified || now.length !== before.length || now.some((b, i) => b !== before[i])) refuse(GONE);
  };
  signal.throwIfAborted();
  // What goes wrong while reading ahead comes back when that part is needed.
  const source = new bunny.BlobSource(file, { handleUnhandledError: () => {} }), input = new bunny.Input({ formats: bunny.ALL_FORMATS, source }), stop = () => input.dispose();
  signal.addEventListener("abort", stop, { once: true });
  source.on("read", alive);
  try {
    const got = await prepare(bunny, input);
    await unchanged();
    signal.throwIfAborted();
    progress(1, "Done");
    return got;
  } catch (e) {
    signal.throwIfAborted();
    await unchanged();
    signal.throwIfAborted();
    if (e instanceof CannotPrepare) throw e;
    if (e instanceof bunny.UnsupportedInputFormatError) return refuse(film ? UNKNOWN.video : UNKNOWN.sound, e);
    return refuse(HALFWAY, e);
  } finally {
    signal.removeEventListener("abort", stop);
    input.dispose();
  }

  async function prepare(bunny: typeof import("mediabunny"), input: import("mediabunny").Input): Promise<Prepared> {
    // A song's cover is no video, and a video given as a song is only its sound. Of several sound tracks the first is the one people hear.
    const video = film ? await input.getPrimaryVideoTrack() ?? refuse(NO_PICTURE) : null, sound = (await input.getAudioTracks())[0] ?? (film ? null : refuse(NO_SOUND));
    const tracks = [video, sound].filter((t) => t !== null);
    // Some recordings start their clock somewhere else than at nought.
    const zero = Math.max(0, await input.getFirstTimestamp(tracks)), long = await input.computeDuration(tracks) - zero;
    // Sound is packed in blocks, so exactly an hour often comes out a little over.
    if (long >= MOST_SECONDS + 1) refuse(LONG);
    let missing = await short(tracks, zero, long);
    if (!(long > 0) || (long < 1 && missing > SPARE)) refuse(DAMAGED);
    if (long < 1) refuse(SHORT);
    let seconds = Math.min(long, MOST_SECONDS);
    if (video && !(await video.canDecode())) refuse(PICTURE);
    if (sound && !(await sound.canDecode())) refuse(SOUND);
    signal.throwIfAborted();

    const width = video ? await video.getDisplayWidth() : 0, height = video ? await video.getDisplayHeight() : 0;
    const copy = video ? copyOf(seconds, width, height) : null, first = ratesFor(copy?.fps ?? 0);
    const mp4: Way = { mime: "video/mp4", format: () => new bunny.Mp4OutputFormat(), video: "avc", audio: "aac" }, webm = (codec: "vp9" | "vp8"): Way => ({ mime: "video/webm", format: () => new bunny.WebMOutputFormat(), video: codec, audio: "opus" });
    const ways: Way[] = [];
    // Firefox has no encoder for AAC, but every browser that can do this at all has one for Opus. So nothing else has to be loaded for it.
    for (const w of copy ? [mp4, webm("vp9"), webm("vp8")] : [{ mime: "audio/webm", format: () => new bunny.WebMOutputFormat(), audio: "opus" } as Way]) {
      const sounds = !sound || (await bunny.canEncodeAudio(w.audio, { numberOfChannels: 1, sampleRate: SOUND_RATE, quality: new bunny.Quality({ bitrate: first.audio }) }));
      if (sounds && (!copy || (await bunny.canEncodeVideo(w.video!, { width: copy.width, height: copy.height, quality: new bunny.Quality({ bitrate: first.video }) })))) ways.push(w);
    }
    if (!ways.length) refuse(OLD);

    // What is looked at and listened to while the copy is made, so the file is decoded once.
    const meter = soundMeter(SOUND_RATE), greys: Uint8Array[] = [], times: number[] = [], small = copy && new OffscreenCanvas(SIDE, SIDE).getContext("2d", { willReadFrequently: true });
    // Four pictures a second are compared in a short film, and both of the two a second in a long one.
    const every = copy ? Math.ceil(copy.fps / 4) : 1, reached = { video: 0, audio: 0 };
    let plane = new Float32Array(0), rested = performance.now();
    const rest = async () => { alive(); if (performance.now() - rested > BUSY) { await breathe(); rested = performance.now(); } };
    const listen = (from: number) => async (s: AudioSample) => {
      const at = from + s.timestamp;
      if (plane.length < s.numberOfFrames) plane = new Float32Array(s.numberOfFrames);
      const heard = plane.subarray(0, s.numberOfFrames);
      try { s.copyTo(heard, { planeIndex: 0, format: "f32-planar" }); } catch (e) { s.close(); throw e; }
      meter.add(heard, at);
      reached.audio = Math.max(reached.audio, at + s.duration);
      await rest();
      return s;
    };
    const look = (from: number) => async (s: VideoSample) => {
      const at = from + s.timestamp;
      reached.video = Math.max(reached.video, at + s.duration);
      // A clip that is made again shows the same pictures again.
      if (Math.round(at * copy!.fps) % every === 0 && at > (times.at(-1) ?? -1)) {
        s.draw(small!, 0, 0, SIDE, SIDE);
        const { data } = small!.getImageData(0, 0, SIDE, SIDE), grey = new Uint8Array(SIDE * SIDE);
        for (let i = 0; i < grey.length; i++) grey[i] = (data[i * 4]! * 77 + data[i * 4 + 1]! * 150 + data[i * 4 + 2]! * 29) >> 8;
        greys.push(grey); times.push(at);
      }
      await rest();
      return s;
    };

    const plan = clipsFor(seconds), clips: Prepared["clips"] = [], share = video ? 0.9 : 1;
    // Kept from clip to clip: an encoder that overspends does it every time, and each clip made twice takes twice as long.
    let rates = first;
    for (const [n, [from, to]] of plan.entries()) {
      const what = `${video ? "Making a small copy" : "Listening and making a small copy"}${plan.length > 1 ? `, part ${n + 1} of ${plan.length}` : ""}`;
      let size = 1, blob: Blob | null = null;
      for (let tries = 0; !blob; tries++) {
        const way = ways[0]!;
        try {
          blob = await clip(way, from, to, rates, size, (p) => progress(((from + p * (to - from)) / seconds) * share, what));
        } catch (e) {
          // A browser may promise an encoder and then fail with it. Later clips are packed like the first.
          if (signal.aborted || clips.length || ways.length < 2) throw e;
          ways.shift();
          continue;
        }
        if (blob.size <= MOST_BYTES) break;
        if (tries > 4) refuse(HEAVY);
        rates = lowerRates(rates, blob.size);
        // Grain, rain or confetti can stay too large however little an encoder is allowed. A smaller picture has less of it.
        if (tries) size *= 0.7;
        blob = null;
      }
      clips.push({ from, to, blob, mime: ways[0]!.mime });
      // Not worth another ten minutes when the file is another one by now.
      await unchanged();
    }
    // Decoders may stop at a broken place without a word. What comes after the last picture and the last sound isn't there for anyone.
    let lost = 0;
    for (const [track, end] of [[video, reached.video], [sound, reached.audio]] as const) if (track) lost = Math.max(lost, Math.min(seconds, await track.computeDuration() - zero) - end);
    if (lost > SPARE) {
      missing = Math.max(0, missing) + lost;
      seconds = Math.min(seconds, Math.max(reached.video, reached.audio));
      if (seconds < 1) refuse(DAMAGED);
      while (clips.length > 1 && clips.at(-1)!.from >= seconds) clips.pop();
      clips.at(-1)!.to = Math.min(clips.at(-1)!.to, seconds);
    }

    const stills: Prepared["stills"] = [];
    if (video) {
      const scale = Math.min(1, 960 / Math.max(width, height)), sink = new bunny.CanvasSink(video, { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), fit: "contain", poolSize: 1 });
      // A picture of the copy stands for a moment that begins with it, so the new scene is surely there at the end of that moment.
      const at = stillsAt(seconds, cutsIn(greys).map((i) => Math.min(seconds - 0.05, times[i]! + 0.9 / copy!.fps)));
      // The sound often begins a moment before the picture does. Until then the first picture stands for it, a thousandth in, as times are rounded.
      const opening = await video.getFirstTimestamp() + 0.001;
      let n = 0;
      for await (const got of sink.canvasesAtTimestamps(at.map((t) => Math.max(zero + t, opening)))) {
        signal.throwIfAborted();
        if (!got) throw new Error(`No picture at ${at[n]} s`);
        stills.push({ at: at[n]!, jpeg: await jpegOf(got.canvas) });
        progress(share + ((1 - share) * ++n) / at.length, "Taking still pictures");
        await rest();
      }
      if (n < at.length) throw new Error(`Only ${n} pictures of ${at.length}`);
    }
    return { seconds, ...(missing > SPARE ? { missing: { seconds: Math.round(missing) } } : {}), ...(video ? { width, height } : {}), stills, clips, measured: sound ? meter.end(seconds) : { loudness: [], quiet: [], bpm: null } };

    /** How many seconds a file lacks of the length it was made with, where it says that. A file cut off on its way still does. */
    async function short(tracks: (InputVideoTrack | InputAudioTrack)[], zero: number, long: number): Promise<number> {
      const format = await input.getFormat(), meant = await input.getDurationFromMetadata(tracks), text = (from: number, to: number) => new TextDecoder("latin1").decode(before.subarray(from, to));
      // A recording as plain samples gives its size in bytes. Nought or as much as fits means whoever wrote it didn't know yet.
      if (format === bunny.WAVE) { const says = new DataView(before.buffer).getUint32(4, true) + 8; return text(0, 4) === "RIFF" && says > size && says < 0x7ffff000 ? (long * (says - size)) / size : 0; }
      if (meant === null) return 0;
      // This one gives the length of all its tracks together, and one that isn't used here may be the longest.
      if (format === bunny.MATROSKA || format === bunny.WEBM) return meant - Math.max(zero + long, await input.computeDuration());
      // Without a note at its start the length of an MP3 is worked out from its first block, which is only right where all blocks are alike.
      if (format === bunny.MP3 && !/Xing|Info/.test(text(0, 65_536))) {
        const track = tracks[0]!, first = await new bunny.EncodedPacketSink(track).getFirstPacket(), { averageBitrate } = await track.computePacketStats();
        if (!first || Math.abs((first.byteLength * 8) / first.duration / averageBitrate - 1) > 0.01) return 0;
      }
      return meant - zero - long;
    }
    async function clip(way: Way, from: number, to: number, rates: Rates, size: number, onProgress: (p: number) => void): Promise<Blob> {
      const target = new bunny.BufferTarget();
      const conversion: Conversion = await bunny.Conversion.init({
        input, output: new bunny.Output({ format: way.format(), target }), trim: { start: zero + from, end: zero + to }, copy: false, tags: {}, showWarnings: false,
        video: (t: InputVideoTrack) => (t.id !== video?.id ? { discard: true } : { codec: way.video, width: evenly(copy!.width * size), height: evenly(copy!.height * size), fit: "contain", frameRate: copy!.fps, quality: new bunny.Quality({ bitrate: rates.video }), allowTransformationMetadata: false, process: look(from) }),
        audio: (t: InputAudioTrack) => (t.id !== sound?.id ? { discard: true } : { codec: way.audio, numberOfChannels: 1, sampleRate: SOUND_RATE, quality: new bunny.Quality({ bitrate: rates.audio }), process: listen(from) }),
      });
      if (conversion.utilizedTracks.length !== tracks.length) throw new Error(`Left out: ${conversion.discardedTracks.map((d) => d.reason).join(", ")}`);
      const cancel = () => void conversion.cancel().catch(() => {});
      signal.throwIfAborted();
      signal.addEventListener("abort", cancel, { once: true });
      conversion.onProgress = onProgress;
      try { await conversion.execute(); } finally { signal.removeEventListener("abort", cancel); }
      return new Blob([target.buffer!], { type: way.mime });
    }
  }
}
