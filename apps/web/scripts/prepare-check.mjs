// Prepares small films and recordings in WebKit, Chromium and Firefox, the way New test does, and fails when what comes out isn't what a test needs.
// The browsers' own decoders and encoders do the work, and each has others, so no test without a browser could tell.
// Usage: node apps/web/scripts/prepare-check.mjs [webkit] [chromium] [firefox]    all three unless named, about two minutes
//        node apps/web/scripts/prepare-check.mjs --minutes=60 [webkit] [chrome]   a long film in 1080p, with the time and memory it takes. Needs 2 GB of disk for a while.
//        `chrome` is the Chrome on this computer, which decodes with its graphics chip. The Chromium that comes with Playwright can't, and takes far longer.
//
// Everything is local and nothing is downloaded: the films are drawn and the sound is made here. The page is the app's own code under the app's own security policy.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BufferSource, ALL_FORMATS, EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource, FilePathTarget, Input, Mp4OutputFormat, Output } from "mediabunny";
import { policy } from "../src/lib/csp.ts";

const web = resolve(import.meta.dirname, ".."), fromRunner = createRequire(join(web, "../runner/package.json"));
const playwright = fromRunner("playwright"), esbuild = fromRunner("esbuild");
const args = process.argv.slice(2), minutes = Number(args.find((a) => a.startsWith("--minutes="))?.slice(10) ?? 0), named = args.filter((a) => !a.startsWith("--")), browsers = named.length ? named : ["webkit", "chromium", "firefox"];
const folder = mkdtempSync(join(tmpdir(), "climbos-prepare-")), wrong = [], running = new Set();
const fail = (where, what) => { const line = `${where}: ${what}`; if (!wrong.includes(line)) { wrong.push(line); console.log(`  ✗ ${line}`); } };
let closing = null, broken = false;
const close = () => (closing ??= (async () => { clearTimeout(timer); server.close(); await Promise.all([...running].map((b) => Promise.race([b.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]))); rmSync(folder, { recursive: true, force: true }); })());
const LIMIT = minutes ? 3_600_000 : 600_000, timer = setTimeout(() => void close().then(() => { console.error(`The check took over ${LIMIT / 1000} seconds.`); process.exit(1); }), LIMIT);
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => void close().then(() => process.exit(1)));

// ---- The two pages: one makes films, the other is where a person adds them

/** Runs in Chromium. Draws a film or plays a tune into a file. */
const MAKER = `
import { AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, MpegTsOutputFormat, Output, Quality, WebMOutputFormat } from "mediabunny";
/** Clicks at a tempo, with a silence in it when asked. */
async function tune(seconds, bpm, still) {
  const rate = 48000, c = new OfflineAudioContext(2, Math.round(seconds * rate), rate), b = c.createBuffer(1, 1200, rate), d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.sin(i * 0.02) + Math.sin(i * 1.3)) * 0.4 * Math.exp(-i / 300);
  for (let t = 0; t < seconds; t += 60 / bpm) { if (still && t >= still[0] && t < still[1]) continue; const s = c.createBufferSource(); s.buffer = b; s.connect(c.destination); s.start(t); }
  return c.startRendering();
}
/** Each scene has a colour of its own, a white bar at the top as people see it, and something that moves. */
function draw(x, w, h, t, cuts, turned, busy) {
  const n = cuts.filter((c) => t >= c).length;
  x.save();
  if (turned) { x.translate(0, h); x.rotate(-Math.PI / 2); [w, h] = [h, w]; }
  x.fillStyle = ["#c02020", "#2040c0", "#20a040", "#e0c020", "#802080"][n % 5]; x.fillRect(0, 0, w, h);
  x.fillStyle = "#000"; x.fillRect(w * (0.1 + 0.15 * (n % 4)), h * 0.4, w * 0.3, h * 0.3);
  x.fillStyle = "#fff"; x.fillRect(0, 0, w, h * 0.1); x.fillRect(((t * 0.05) % 1) * w, h * 0.85, w * 0.05, h * 0.05);
  if (busy) for (let i = 0; i < 400; i++) { x.fillStyle = "hsl(" + ((i * 47 + t * 40) % 360) + " 60% 50%)"; x.fillRect(((i * 97) % 100) / 100 * w + Math.sin(t + i) * 20, ((i * 61) % 100) / 100 * h * 0.8 + h * 0.1, w * 0.03, h * 0.03); }
  x.restore();
}
window.make = async (o) => {
  const target = new BufferTarget(), out = new Output({ format: o.webm ? new WebMOutputFormat() : o.ts ? new MpegTsOutputFormat() : new Mp4OutputFormat({ fastStart: o.fragments ? "fragmented" : "in-memory" }), target });
  let pictures, x, sound;
  if (o.size) {
    const canvas = new OffscreenCanvas(...o.size); x = canvas.getContext("2d", { alpha: false });
    pictures = new CanvasSource(canvas, { codec: o.webm ? "vp9" : "avc", quality: new Quality({ bitrate: o.bitrate ?? 1e6 }) });
    // An upright phone film is stored on its side, with a note to turn it.
    out.addVideoTrack(pictures, o.turned ? { rotation: 90 } : {});
  }
  if (o.sound) { sound = new AudioBufferSource({ codec: o.webm ? "opus" : "aac", quality: new Quality({ bitrate: 128000 }) }); out.addAudioTrack(sound); }
  if (o.second) { o.second = new AudioBufferSource({ codec: "aac", quality: new Quality({ bitrate: 64000 }) }); out.addAudioTrack(o.second); }
  if (o.cover) { const c = new OffscreenCanvas(300, 300); c.getContext("2d").fillRect(0, 0, 300, 300); out.setMetadataTags({ title: "A song", images: [{ data: new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer()), mimeType: "image/png", kind: "coverFront" }] }); }
  await out.start();
  const film = async () => { for (let t = 0, i = 0; pictures && t < o.seconds - 0.001; i++) { const long = (o.uneven ? [1, 1, 3, 1, 2, 6][i % 6] : 1) / o.fps; draw(x, ...o.size, t, o.cuts ?? [], o.turned, o.busy); await pictures.add(t + (o.late ?? 0), Math.min(long, o.seconds - t)); t += long; } pictures?.close(); };
  const play = async () => { if (sound) { await sound.add(await tune(o.sound, o.bpm ?? 120, o.still)); sound.close(); } if (o.second) { await o.second.add(await tune(5, 90)); o.second.close(); } };
  await Promise.all([film(), play()]);
  await out.finalize();
  const reader = new FileReader(), read = new Promise((r) => { reader.onload = () => r(reader.result.split(",")[1]); });
  reader.readAsDataURL(new Blob([target.buffer]));
  return read;
};`;
/** The page a person is on. What it gives back is measured here, as pictures and clips can't leave it. */
const PAGE = `
import { CannotPrepare, prepareMedia } from "./src/lib/prepare/media.ts";
const base64 = (blob) => new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result.split(",")[1]); f.readAsDataURL(blob); });
window.prepare = async (kind, o = {}) => {
  const file = document.querySelector("input").files[0], said = [], stop = new AbortController(), began = performance.now();
  // How long the page goes without a moment to draw. A timer asks for one every 4 ms.
  let last = performance.now(), held = 0, over = 0; const slow = [];
  const tick = setInterval(() => { const now = performance.now(), gap = now - last - 4; held = Math.max(held, gap); if (gap > 50) { over++; slow.push([Math.round(now - began), Math.round(gap), said.at(-1)?.[1]]); } last = now; }, 4);
  window.at = 0;
  try {
    const got = await prepareMedia(file, { kind }, { signal: stop.signal, progress: (p, what) => { said.push([p, what]); window.at = p; if (o.stopAt !== undefined && p >= o.stopAt) stop.abort(); } });
    const took = performance.now() - began;
    clearInterval(tick);
    const stills = [];
    for (const s of got.stills) {
      if (o.light) { stills.push({ bytes: s.jpeg.size }); continue; }
      const b = await createImageBitmap(s.jpeg), c = new OffscreenCanvas(b.width, b.height), x = c.getContext("2d", { willReadFrequently: true });
      x.drawImage(b, 0, 0);
      const spot = (fx, fy) => [...x.getImageData(Math.floor(b.width * fx), Math.floor(b.height * fy), 1, 1).data].slice(0, 3);
      stills.push({ at: s.at, type: s.jpeg.type, bytes: s.jpeg.size, width: b.width, height: b.height, top: spot(0.5, 0.04), left: spot(0.03, 0.25) }); b.close();
    }
    return { ...got, stills, clips: await Promise.all(got.clips.map(async (c) => ({ from: c.from, to: c.to, mime: c.mime, type: c.blob.type, bytes: c.blob.size, data: o.light ? "" : await base64(c.blob) }))), took, held, over, slow, said };
  } catch (e) { return { refused: e instanceof CannotPrepare ? e.message : null, name: e?.name, why: String(e?.cause ?? e) + "\\n" + (e?.cause?.stack ?? e?.stack ?? ""), said, took: performance.now() - began }; }
  finally { clearInterval(tick); }
};`;
/** The web build finds the worker by its address in the source. Here it is packed beside the page and gets one that this server has. */
const worker = { name: "worker", setup: (b) => b.onLoad({ filter: /prepare\/media\.ts$/ }, ({ path }) => { const contents = readFileSync(path, "utf8").replace('new URL("./media.worker.ts", import.meta.url)', '"/worker.js"'); if (!contents.includes('"/worker.js"')) throw new Error("The worker isn’t started the way this check knows."); return { contents, loader: "ts" }; }) };
const pack = async (name, contents, splitting) => (await esbuild.build({ plugins: [worker], stdin: { contents, resolveDir: web, loader: "ts" }, bundle: true, splitting, format: "esm", platform: "browser", target: "es2023", minify: true, write: false, outdir: "/", entryNames: name, chunkNames: "chunk-[hash]", logLevel: "error" })).outputFiles.map((f) => [f.path, f.text]);
const scripts = new Map([...(await pack("maker", MAKER, false)), ...(await pack("page", PAGE, true)), ...(await pack("worker", 'import "./src/lib/prepare/media.worker.ts";', true))]);
const MARK = "check", header = policy(false, "https://some-deployment.convex.site", MARK);
const server = http.createServer((q, r) => {
  const script = scripts.get(q.url);
  if (script) return r.writeHead(200, { "content-type": "text/javascript" }).end(script);
  if (q.url === "/favicon.ico") return r.writeHead(204).end();
  r.writeHead(200, { "content-type": "text/html", "content-security-policy": header }).end(`<!doctype html><title>Check</title><input type="file"><script type="module" nonce="${MARK}" src="${q.url === "/make" ? "/maker.js" : "/page.js"}"></script>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const site = `http://127.0.0.1:${server.address().port}`;

async function open(name, path) {
  const before = new Set(processes().map((p) => p.pid)), browser = await (name === "chrome" ? playwright.chromium.launch({ channel: "chrome" }) : playwright[name].launch());
  running.add(browser);
  const page = await browser.newPage(), asked = [];
  let workers = 0;
  await page.exposeBinding("refusedByPolicy", (_, what) => fail(name, `the security policy refused ${what}`));
  await page.addInitScript(() => { document.addEventListener("securitypolicyviolation", (e) => window.refusedByPolicy(`${e.blockedURI || "something inline"} (${e.effectiveDirective})`)); addEventListener("unhandledrejection", (e) => window.refusedByPolicy(`nothing, but an error was left lying: ${e.reason?.stack ?? e.reason}`)); });
  page.on("console", (m) => { if (["error", "warning"].includes(m.type()) && !broken) fail(name, m.text()); });
  page.on("pageerror", (e) => fail(name, e.message));
  page.on("worker", () => { workers++; });
  page.on("request", (q) => asked.push(new URL(q.url()).pathname));
  await page.goto(site + path);
  await page.waitForFunction(() => window.make ?? window.prepare);
  // Other browsers of this kind may start later on, for other work.
  const own = new Set(processes().filter((p) => !before.has(p.pid) && (name === "chrome" ? /Google Chrome.*(--headless|--type)/ : new RegExp(`ms-playwright/${name}`)).test(p.command)).map((p) => p.pid));
  return { page, asked, workers: () => workers, version: browser.version(), own, close: async () => { await browser.close(); running.delete(browser); } };
}
const processes = () => execFileSync("ps", ["-axo", "pid=,ppid=,rss=,command="], { maxBuffer: 1e8 }).toString().split("\n").map((l) => l.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map(([, pid, parent, rss, command]) => ({ pid, parent, rss: Number(rss), command }));
/** What Activity Monitor calls memory, in MB: what a process shares with others counts once. Only macOS can say it. */
function memory(of) {
  try { return [...execFileSync("footprint", of.flatMap((p) => ["-p", p.pid]), { maxBuffer: 1e8, stdio: ["ignore", "pipe", "ignore"] }).toString().matchAll(/phys_footprint: ([\d.]+) (KB|MB|GB)/g)].reduce((t, [, n, unit]) => t + Number(n) * { KB: 1 / 1024, MB: 1, GB: 1024 }[unit], 0); } catch { return of.reduce((t, p) => t + p.rss / 1024, 0); }
}
const saved = (name, data) => { const path = join(folder, name); writeFileSync(path, data); return path; };
/** A recording as plain samples, eight bits each: an hour of it is 29 MB, and nothing has to encode it. */
function wav(seconds, rate = 8000) {
  const b = Buffer.alloc(44 + seconds * rate, 128);
  b.write("RIFF", 0); b.writeUInt32LE(b.length - 8, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write("data", 36); b.writeUInt32LE(seconds * rate, 40);
  for (let i = 0; i < seconds * rate; i++) b[44 + i] = 128 + Math.round(60 * Math.sin((i * 2 * Math.PI * 220) / rate));
  return b;
}
/** What is really in a clip, read back by itself. */
async function inside(clip) {
  const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(Buffer.from(clip.data, "base64")) }), video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack(), stats = video && (await video.computePacketStats());
  return { seconds: await input.computeDuration(), tracks: (await input.getTracks()).length, video: video && { codec: await video.getCodec(), width: await video.getDisplayWidth(), height: await video.getDisplayHeight(), turned: await video.getRotation(), fps: stats.averagePacketRate }, audio: audio && { codec: await audio.getCodec(), channels: await audio.getNumberOfChannels(), rate: await audio.getSampleRate(), seconds: await audio.computeDuration() } };
}
/** Twenty seconds or so of an MP3 without a tune: 128 kbit/s at 48 kHz makes every frame 384 bytes, and one of zeros after its header is a silent one. */
const mp3 = (seconds) => { const b = Buffer.alloc(Math.round((seconds * 48_000) / 1152) * 384); for (let i = 0; i < b.length; i += 384) b.writeUInt32BE(0xfffb94c4, i); return b; };
/** The same file with something else where part of it was. */
const spoilt = (b, from, to, fill) => { const c = Buffer.from(b); for (let i = Math.round(b.length * from); i < b.length * to; i++) c[i] = fill(i); return c; };
const near = (a, b, by) => Math.abs(a - b) <= by;

// ---- The small films, in each browser

async function small() {
  const maker = await open("chromium", "/make"), make = async (name, o) => saved(name, Buffer.from(await maker.page.evaluate((o) => window.make(o), o), "base64"));
  const files = {
    portrait: await make("portrait.mp4", { size: [640, 360], turned: true, uneven: true, fps: 30, seconds: 20, cuts: [5, 10.5, 15], sound: 20, second: true }),
    silent: await make("silent.webm", { webm: true, size: [320, 180], fps: 24, seconds: 20, cuts: [6] }),
    song: await make("song.m4a", { seconds: 20, sound: 20, bpm: 100, still: [9, 13], cover: true }),
    // Over ten minutes, so it is cut in two, and its sound stops before the second clip begins.
    long: await make("long.mp4", { size: [160, 90], fps: 2, seconds: 605, cuts: [100, 400.5, 602], sound: 595 }),
    // The sound begins a moment before the picture, as in many recordings.
    late: await make("late.mp4", { size: [320, 180], fps: 25, seconds: 20, sound: 20, late: 0.04 }), fragments: await make("fragments.mp4", { size: [320, 180], fps: 25, seconds: 20, sound: 20, late: 0.04, fragments: true }), ts: await make("late.ts", { size: [320, 180], fps: 25, seconds: 20, sound: 20, late: 0.04, ts: true }),
    wide: await make("wide.webm", { webm: true, size: [5120, 320], fps: 24, seconds: 6, cuts: [3] }),
    talk: saved("talk.wav", wav(601)), over: saved("over.wav", wav(3605)), text: saved("notes.mp4", "Not a film at all. ".repeat(500)),
  };
  await maker.close();
  const whole = readFileSync(files.portrait);
  files.cut = saved("cut.mp4", whole.subarray(0, Math.round(whole.length * 0.5)));
  const film = readFileSync(files.long), talk = readFileSync(files.talk);
  files.ending = saved("ending.mp4", film.subarray(0, Math.round(film.length * 0.925)));
  files.blank = saved("blank.mp4", spoilt(film, 0.9, 1, () => 0));
  files.shortTalk = saved("short.wav", talk.subarray(0, Math.round(talk.length * 0.95)));
  files.mp3 = saved("whole.mp3", mp3(120)); files.brokenMp3 = saved("broken.mp3", spoilt(mp3(120), 0.4, 0.5, (i) => (i * 7) % 251));

  for (const name of browsers) {
    const began = Date.now(), { page, asked, workers, version, close } = await open(name, "/");
    if (asked.some((a) => (scripts.get(a)?.length ?? 0) > 100_000)) fail(name, "Mediabunny was loaded before a file was chosen");
    let where = "", longest = 0;
    const no = (what) => fail(`${name}, ${where}`, what), expect = (ok, what) => { if (!ok) no(what); };
    /** `meanwhile` is what happens to the file on the disk: before the work begins at 0, or that far into it. The file is a copy, so the next browser has it whole. */
    const run = async (title, file, kind, o, meanwhile) => {
      where = title;
      const path = meanwhile ? join(folder, `changing-${name}${files[file].slice(files[file].lastIndexOf("."))}`) : files[file];
      if (meanwhile) copyFileSync(files[file], path);
      await page.setInputFiles("input", path);
      if (meanwhile && !meanwhile.at) meanwhile.do(path);
      const going = page.evaluate(([k, o]) => window.prepare(k, o), [kind, o]);
      if (meanwhile?.at) { await page.waitForFunction((at) => window.at >= at, meanwhile.at, { polling: 5 }); meanwhile.do(path); }
      const r = await going;
      longest = Math.max(longest, r.held ?? 0);
      console.log(`  ${name}, ${title}: ${(r.took / 1000).toFixed(1)} s${r.held === undefined ? "" : `, page held up at most ${Math.round(r.held)} ms`}${r.slow?.length ? ` ${JSON.stringify(r.slow)}` : ""}${r.missing ? `, ${r.missing.seconds} s missing` : ""}${r.refused ? `: ${r.refused}` : ""}`);
      const ps = r.said.map((s) => s[0]);
      expect(ps.every((p, i) => p >= 0 && p <= 1 && (!i || p >= ps[i - 1])), "the progress went back or out of its range");
      return r;
    };
    const good = async (...a) => { const r = await run(...a); if ("refused" in r) { no(`didn’t work: ${r.refused ?? r.name} ${r.why}`); return null; } expect(r.said.at(-1)[0] === 1, "the progress didn’t reach the end"); r.inside = await Promise.all(r.clips.map(inside)); expect(r.clips.every((c) => c.bytes > 0 && c.bytes <= 16_000_000 && c.type === c.mime), "a clip has no size, is over 16 MB or has another type"); return r; };
    const refused = async (title, file, kind, says) => { const r = await run(title, file, kind); expect(r.refused && says.test(r.refused), `should have said ${says}, and said ${r.refused ?? (r.clips ? `nothing, it worked for ${r.seconds} s` : r.why)}`); };
    const lit = (p, hex) => near(p[0], parseInt(hex.slice(0, 2), 16), 40) && near(p[1], parseInt(hex.slice(2, 4), 16), 40) && near(p[2], parseInt(hex.slice(4), 16), 40);

    let r = await good("an upright phone film with uneven pictures", "portrait", "video");
    if (r) {
      const [i] = r.inside;
      expect(near(r.seconds, 20, 0.2) && r.width === 360 && r.height === 640, `is ${r.seconds} s of ${r.width} × ${r.height}`);
      expect(r.clips.length === 1 && i.tracks === 2 && i.video.width === 360 && i.video.height === 640 && !i.video.turned && near(i.video.fps, 24, 1.5), `the copy is ${JSON.stringify(i)}`);
      expect(i.audio.channels === 1 && near(i.audio.seconds, 20, 0.3), `the copy’s sound is ${JSON.stringify(i.audio)}`);
      const at = r.stills.map((s) => s.at);
      expect(at.length === 7 && [0, 3, 5, 8, 10.5, 15, 18].every((t, n) => near(at[n], t, 0.35)), `the stills are at ${at.map((t) => t.toFixed(2))}`);
      for (const s of r.stills) {
        expect(s.type === "image/jpeg" && s.width === 360 && s.height === 640 && s.bytes > 1000, `a still is ${JSON.stringify(s)}`);
        expect(lit(s.top, "ffffff"), `the still at ${s.at} isn’t the right way up: ${s.top}`);
        const scene = ["c02020", "2040c0", "20a040", "e0c020"][[5, 10.5, 15].filter((c) => s.at >= c).length];
        expect(lit(s.left, scene), `the still at ${s.at} shows another scene: ${s.left}`);
      }
      expect(near(r.measured.bpm ?? 0, 120, 2), `the first sound track has 120 beats a minute, not ${r.measured.bpm}`);
      expect(r.measured.loudness.length === Math.ceil(r.seconds - 0.01) && r.measured.loudness.slice(0, 19).every((l) => l > 0.3 && l <= 1), `loudness ${r.measured.loudness}`);
    }
    r = await good("a film without sound", "silent", "video");
    if (r) {
      const [i] = r.inside;
      expect(r.clips.length === 1 && i.tracks === 1 && i.video.width === 320 && i.video.height === 180, `the copy is ${JSON.stringify(i)}`);
      expect(!r.measured.loudness.length && !r.measured.quiet.length && r.measured.bpm === null, `measured ${JSON.stringify(r.measured)}`);
      expect(r.stills.length === 5 && r.stills.some((s) => near(s.at, 6, 0.3)), `the stills are at ${r.stills.map((s) => s.at)}`);
    }
    for (const kind of ["song", "audioAd"]) {
      r = await good(`a song with a cover, as ${kind}`, "song", kind);
      if (!r) continue;
      const [i] = r.inside, [q] = r.measured.quiet;
      expect(!r.stills.length && r.width === undefined && r.clips.length === 1 && r.clips[0].mime === "audio/webm" && i.tracks === 1 && i.audio.codec === "opus" && i.audio.channels === 1 && near(i.seconds, 20, 0.2), `the copy is ${JSON.stringify(i)}`);
      // An encoder spends less on silence and more on clicks than it is asked to.
      expect(r.clips[0].bytes > 20_000 && r.clips[0].bytes < 300_000, `the copy is ${r.clips[0].bytes} bytes`);
      expect(near(r.measured.bpm ?? 0, 100, 2), `100 beats a minute, not ${r.measured.bpm}`);
      expect(r.measured.quiet.length === 1 && near(q[0], 8.5, 0.6) && near(q[1], 13.2, 0.3), `the silence is ${JSON.stringify(r.measured.quiet)}`);
    }
    r = await good("only the sound of a film", "portrait", "song");
    if (r) expect(!r.stills.length && r.inside[0].tracks === 1 && !r.inside[0].video, `the copy is ${JSON.stringify(r.inside[0])}`);
    r = await good("a film over ten minutes whose sound stops early", "long", "video");
    if (r) {
      expect(JSON.stringify(r.clips.map((c) => [c.from, Math.round(c.to)])) === "[[0,600],[600,605]]" && near(r.inside[0].seconds, 600, 0.6) && near(r.inside[1].seconds, 5, 0.6), `the clips are ${JSON.stringify(r.inside)}`);
      expect(near(r.inside[0].video.fps, 2, 0.1), `the copy has ${r.inside[0].video.fps} pictures a second`);
      for (const c of [100, 400.5, 602]) expect(r.stills.some((s) => near(s.at, c, 0.5)), `no still at the cut at ${c}: ${r.stills.map((s) => s.at.toFixed(1))}`);
      expect(r.measured.loudness.length === 605 && near(r.measured.quiet.at(-1)?.[0] ?? 0, 595, 0.6), `the silence is ${JSON.stringify(r.measured.quiet)} in ${r.measured.loudness.length} s`);
    }
    r = await good("a talk of 10:01", "talk", "spoken");
    if (r) expect(r.clips.length === 2 && near(r.inside[0].seconds, 600, 0.2) && near(r.inside[1].seconds, 1, 0.2) && r.measured.bpm === null && r.measured.loudness.every((l) => near(l, 0.84, 0.02)), `the clips are ${JSON.stringify(r.inside)}, the tempo ${r.measured.bpm}`);
    await refused("a recording over an hour", "over", "spoken", /over 60 minutes/);
    await refused("a text with a film’s name", "text", "video", /MP4, MOV or WebM/);
    await refused("a song given as a video", "song", "video", /no video in this file/);
    await refused("a silent film given as a song", "silent", "song", /no sound in this file/);
    for (const [title, file] of [["a film whose sound starts first", "late"], ["the same in fragments", "fragments"], ["the same as a broadcast", "ts"]]) {
      r = await good(title, file, "video");
      if (r) expect(r.stills.map((s) => Math.round(s.at)).join() === "0,3,8,18" && r.missing === undefined, `the stills are at ${r.stills.map((s) => s.at)}, missing ${JSON.stringify(r.missing)}`);
    }
    r = await good("a very wide film", "wide", "video");
    if (r) expect(r.inside[0].video.width <= 1280 && near(r.inside[0].video.width / r.inside[0].video.height, 16, 0.5) && r.stills.length === 2, `the copy is ${JSON.stringify(r.inside[0])}, the stills at ${r.stills.map((s) => s.at)}`);
    /** Plays, but not to the end it promises. */
    const ends = async (title, file, kind, gone, by) => { const r = await good(title, file, kind); if (r) expect(near(r.missing?.seconds ?? 0, gone, by), `missing is ${JSON.stringify(r.missing)} and not ${gone} s, and it is ${r.seconds} s long`); };
    await ends("half of a film", "cut", "video", 11, 3);
    await ends("a film without its ending", "ending", "video", 45, 25);
    await ends("a recording without its ending", "shortTalk", "spoken", 30, 1);
    await ends("a whole MP3", "mp3", "song", 0, 0);
    // Mediabunny reads no further than the hole, so what comes after it is missing too.
    await ends("an MP3 with a hole in it", "brokenMp3", "song", 72, 1);
    r = await run("a film whose ending is blank", "blank", "video");
    expect(r.refused || r.missing?.seconds > 2, `said nothing, and is ${r.seconds} s long`);
    // The file on the disk changes or goes away while it is being read. Browsers complain about that in the console by themselves.
    broken = true;
    const other = (path) => copyFileSync(files.ending, path), away = (path) => rmSync(path), moved = (path) => renameSync(path, `${path}.moved`);
    for (const [title, at, change, says] of [["another file in its place at 10%", 0.1, other, /changed/], ["another file in its place at 50%", 0.5, other, /changed/], ["a file deleted before", 0, away, /deleted, moved/], ["a file deleted at 30%", 0.3, away, /deleted, moved/], ["a file moved at 30%", 0.3, moved, /deleted, moved/]]) {
      r = await run(title, "long", "video", {}, { at, do: change });
      expect(r.refused && says.test(r.refused), `should have said ${says}, and said ${r.refused ?? (r.clips ? `nothing, it worked with ${r.stills.length} stills` : r.why)}`);
    }
    await page.waitForTimeout(500);
    broken = false;
    r = await run("stopping in the middle", "long", "video", { stopAt: 0.3 });
    expect(r.name === "AbortError" && r.refused === null, `gave ${JSON.stringify(r).slice(0, 300)}`);
    // Whatever was still being decoded has a moment to complain.
    await page.waitForTimeout(500);
    expect(workers() > 0, "the work was done on the page, as no worker started");
    // Where a worker can't start, the page does it. That it couldn't be loaded is the one complaint expected here.
    broken = true;
    await page.route("**/worker.js", (q) => q.abort());
    r = await good("a film without a worker", "silent", "video");
    if (r) expect(r.stills.length === 5 && r.clips.length === 1, "it isn’t the same as with one");
    await close();
    broken = false;
    console.log(`${name} ${version}: ${((Date.now() - began) / 1000).toFixed(1)} s, page held up at most ${Math.round(longest)} ms`);
  }
}

// ---- A long film, once in a while

async function long() {
  const maker = await open("chromium", "/make");
  const minute = Buffer.from(await maker.page.evaluate((o) => window.make(o), { size: [1920, 1080], fps: 30, seconds: 60, cuts: [7, 21, 33, 48], sound: 60, busy: true, bitrate: 4e6 }), "base64");
  await maker.close();
  // The same minute again and again, packet by packet, so nothing has to be encoded for an hour.
  const path = join(folder, "long.mp4"), input = new Input({ formats: ALL_FORMATS, source: new BufferSource(minute) }), out = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new FilePathTarget(path) });
  const tracks = [[await input.getPrimaryVideoTrack(), EncodedVideoPacketSource, "addVideoTrack"], [await input.getPrimaryAudioTrack(), EncodedAudioPacketSource, "addAudioTrack"]], sources = [];
  for (const [track, Source, add] of tracks) { const source = new Source(await track.getCodec()); out[add](source); sources.push([source, new EncodedPacketSink(track), await track.getDecoderConfig()]); }
  await out.start();
  for (let n = 0; n < minutes; n++) await Promise.all(sources.map(async ([source, sink, decoderConfig]) => { for await (const p of sink.packets()) if (p.timestamp >= 0 && p.timestamp < 59.999) await source.add(p.clone({ timestamp: p.timestamp + n * 60 }), { decoderConfig }); }));
  await out.finalize();
  console.log(`${minutes} minutes of 1080p at 30 pictures a second, ${Math.round(statSync(path).size / 1e6)} MB`);
  for (const name of browsers) {
    const { page, own, version, close } = await open(name, "/"), mine = () => memory(processes().filter((p) => own.has(p.pid) || (own.has(p.parent) && own.add(p.pid))));
    await page.setInputFiles("input", path);
    const empty = mine(), seen = [];
    let peak = empty, tenth = 0;
    const watch = setInterval(async () => { const now = mine(); peak = Math.max(peak, now); seen.push(Math.round(now)); const p = await page.evaluate(() => window.at).catch(() => 0); if (p >= tenth + 0.1) { tenth = Math.floor(p * 10) / 10; console.log(`  ${name}: ${Math.round(tenth * 100)}% after ${seen.length} s, ${Math.round(now)} MB`); } }, 1000);
    const r = await page.evaluate(() => window.prepare("video", { light: true })).finally(() => clearInterval(watch));
    if ("refused" in r) fail(name, `${r.refused ?? r.name} ${r.why}`);
    else console.log(`${name} ${version}: ${Math.round(r.took / 1000)} s; memory of all its processes ${Math.round(empty)} MB before, ${Math.round(peak)} MB at most (${Math.round(peak - empty)} MB more), each tenth ${seen.filter((_, i) => i % Math.ceil(seen.length / 10) === 0).join(" ")}; ${r.stills.length} stills of ${Math.round(r.stills.reduce((t, s) => t + s.bytes, 0) / 1000)} kB; clips of ${r.clips.map((c) => (c.bytes / 1e6).toFixed(1)).join(", ")} MB ${r.clips[0].mime}; ${r.measured.bpm} beats a minute; page held up at most ${Math.round(r.held)} ms, over 50 ms ${r.over} times`);
    if (peak - empty > 500) fail(name, `took ${Math.round(peak - empty)} MB more, over 500`);
    await close();
  }
}

await (minutes ? long() : small()).catch((e) => { wrong.push(e.stack ?? String(e)); console.error(e); });
await close();
console.log(wrong.length ? `\n${wrong.length} wrong` : "All as it should be.");
process.exit(wrong.length ? 1 : 0);
