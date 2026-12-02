import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SPEECH_MODEL } from "@climbos/leads/models";
import { MODELS, modelFilePath, MODELS_BASE_URL } from "@climbos/leads/models";
import type { WebsiteFacts } from "@climbos/leads";
import type { ShellClient, ShellEvent } from "../shell";
import { modelsApi } from "./api";
import { DownloadPaused, LocalModelsService, modelsBaseUrl } from "./service";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Status = { tier: string; onBattery: boolean; batteryPercent: number | null; memoryPressure: string };

function fakeShell(status: Partial<Status> = {}, handle: (command: string, params: Record<string, unknown>, emit: (e: ShellEvent) => void) => unknown = () => ({})) {
  const listeners = new Map<string, ((e: ShellEvent) => void)[]>();
  const asked: { command: string; params: Record<string, unknown> }[] = [];
  const emit = (e: ShellEvent) => listeners.get(e.topic)?.forEach((h) => h(e));
  const shell: ShellClient = {
    available: true,
    async request<T>(command: string, params: unknown = {}) {
      const p = params as Record<string, unknown>;
      asked.push({ command, params: p });
      if (command === "models.status") return { tier: "8gb", totalMemory: 8 << 30, memoryPressure: "normal", onBattery: false, batteryPercent: 100, loaded: [], ...status } as T;
      return (await handle(command, p, emit)) as T;
    },
    on(topic, handler) {
      listeners.set(topic, [...(listeners.get(topic) ?? []), handler]);
      return () => undefined;
    },
    handlers: {},
    close: () => undefined,
  };
  return { shell, asked };
}

function fakeDb() {
  const settings = new Map<string, unknown>();
  return {
    settings,
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith("select")) return { rows: settings.has(params[0] as string) ? [{ value: settings.get(params[0] as string) }] : [] };
      settings.set(params[0] as string, JSON.parse(params[1] as string));
      return { rows: [] };
    },
  };
}

function dataDir() {
  const d = mkdtempSync(join(tmpdir(), "climbos-models-"));
  dirs.push(d);
  return d;
}

/** Writes a model's files at their manifest sizes (sparse), as if downloaded; with their checksum recorded as the shell does. */
function fakeInstall(dir: string, name: string, pinned = true) {
  const m = MODELS.find((x) => x.name === name)!;
  for (const f of m.files) {
    const p = join(dir, modelFilePath(m, f));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, "");
    // Truncate up to the size without writing it all.
    truncateSync(p, f.size);
    if (pinned) writeFileSync(`${p}.sha256`, JSON.stringify({ sha256: f.sha256, size: f.size }));
  }
}

const facts = (): WebsiteFacts => ({
  url: "https://greengen.com/",
  title: "GreenGen",
  description: "Energy and sustainability for real estate",
  emails: [],
  phones: [],
  socials: [],
  people: [{ name: "Bradford Dockser", role: "Zzz Wizard of Buildings", foundOn: "https://greengen.com/leadership/", email: null, linkedin: null }],
  tech: [],
  contactPage: null,
  address: null,
  pages: [{ url: "https://greengen.com/leadership/", html: "<h3>Bradford Dockser</h3><p>Zzz Wizard of Buildings</p><h3>Mandy Lam</h3><p>Chief Financial Officer</p>" }],
});

describe("local models in the engine", () => {
  it("downloads from updates.climbos.app, or a local folder for testing", () => {
    expect(modelsBaseUrl({})).toBe(MODELS_BASE_URL);
    expect(modelsBaseUrl({ CLIMBOS_MODELS_URL: "/tmp/models/" })).toBe("file:///tmp/models");
    expect(modelsBaseUrl({ CLIMBOS_MODELS_URL: "http://127.0.0.1:8080/models/" })).toBe("http://127.0.0.1:8080/models");
  });

  it("installs a model file by file through the shell, with progress, and shows it installed", async () => {
    const dir = dataDir();
    const { shell, asked } = fakeShell({}, async (command, p, emit) => {
      if (command === "models.install") {
        await new Promise((r) => setTimeout(r, 15));
        emit({ topic: "models.progress", dest: p.dest, received: Number(p.size) / 2, total: p.size });
        const f = String(p.dest);
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, "");
        truncateSync(f, Number(p.size));
        writeFileSync(`${f}.sha256`, JSON.stringify({ sha256: p.sha256, size: p.size }));
      }
      return {};
    });
    const svc = new LocalModelsService({ shell, dataDir: dir, query: fakeDb().query, env: {} });
    svc.install("e5-small");
    expect((await svc.view()).installing?.name).toBe("e5-small");
    // A second request waits its turn (never "X is downloading").
    expect(() => svc.install("gliner-multi")).not.toThrow();
    expect((await svc.view()).downloads.map((d) => [d.name, d.state, d.position])).toEqual([
      ["e5-small", "running", null],
      ["gliner-multi", "queued", 1],
    ]);
    for (let i = 0; i < 100 && svc.downloadBusy(); i++) await new Promise((r) => setTimeout(r, 10));
    const v = await svc.view();
    expect(v.installing).toBeNull();
    expect(v.models.find((m) => m.name === "e5-small")!.installed).toBe(true);
    expect(v.models.find((m) => m.name === "gliner-multi")!.installed).toBe(true);
    expect(v.models.find((m) => m.name === "qwen3-4b")!.forThisMac).toBe(false);
    const urls = asked.filter((a) => a.command === "models.install").map((a) => a.params.url);
    expect(urls.slice(0, MODELS[0]!.files.length)).toEqual(MODELS[0]!.files.map((f) => `${MODELS_BASE_URL}/${f.hf.repo}/resolve/${f.hf.revision}/${f.hf.file}`));
  });

  it("runs no step that is switched off, and saves the switches", async () => {
    const db = fakeDb();
    const { shell, asked } = fakeShell();
    const svc = new LocalModelsService({ shell, dataDir: dataDir(), query: db.query, env: {} });
    // The quality gate's defaults: people (GLiNER), titles and industry on; the rest off.
    expect(await svc.switches()).toMatchObject({ people: true, people_qwen: false, titles: true, industry: true, signals: false, summaries: false });
    await svc.setSwitches({ people: false, titles: false, industry: false });
    expect(await svc.refineFacts(facts(), { name: "GreenGen" })).toEqual([]);
    await svc.setSwitches({ people: true, titles: true, nonsense: true } as never);
    expect(db.settings.get("local_models")).toMatchObject({ people: true, titles: true });
    // Switched on, but no models installed: steps that need them don't run.
    const log = await svc.refineFacts(facts(), { name: "GreenGen" });
    expect(log.map((l) => l.source)).toEqual(["local_models"]);
    expect(asked.some((a) => a.command.startsWith("models.embed") || a.command.startsWith("models.extract"))).toBe(false);
  });

  it("pauses on battery below 20% and under memory pressure", async () => {
    const db = fakeDb();
    db.settings.set("local_models", { people: true });
    const low = new LocalModelsService({ shell: fakeShell({ onBattery: true, batteryPercent: 12 }).shell, dataDir: dataDir(), query: db.query, env: {} });
    expect((await low.refineFacts(facts(), { name: "x" }))[0]!.note).toMatch(/battery at 12%/);
    const tight = new LocalModelsService({ shell: fakeShell({ memoryPressure: "warning" }).shell, dataDir: dataDir(), query: db.query, env: {} });
    expect(await tight.pausedBecause()).toMatch(/memory/);
    const charging = new LocalModelsService({ shell: fakeShell({ onBattery: false, batteryPercent: 12 }).shell, dataDir: dataDir(), query: db.query, env: {} });
    expect(await charging.pausedBecause()).toBeNull();
  });

  it("works on one company at a time on battery, two on power", async () => {
    const db = fakeDb();
    const battery = new LocalModelsService({ shell: fakeShell({ onBattery: true, batteryPercent: 80 }).shell, dataDir: dataDir(), query: db.query, env: {} });
    expect(await battery.pausedBecause()).toBeNull();
    expect(battery.concurrency()).toBe(1);
    const power = new LocalModelsService({ shell: fakeShell().shell, dataDir: dataDir(), query: db.query, env: {} });
    await power.pausedBecause();
    expect(power.concurrency()).toBe(2);
  });

  it("runs the switched-on steps with the installed models and records their sources", async () => {
    const dir = dataDir();
    fakeInstall(dir, "e5-small");
    fakeInstall(dir, "gliner-multi");
    const db = fakeDb();
    db.settings.set("local_models", { people: true, titles: true, industry: true });
    const { shell } = fakeShell({}, (command, p) => {
      if (command === "models.extract_entities") {
        const text = String(p.text);
        const at = (s: string, label: string) => ({ text: s, label, score: 0.9, start: text.indexOf(s), end: text.indexOf(s) + s.length });
        return { entities: [at("Mandy Lam", "person"), at("Chief Financial Officer", "job title")] };
      }
      if (command === "models.embed") return { vectors: (p.texts as string[]).map((t, i) => Array.from({ length: 4 }, (_, d) => (d === i % 4 ? 1 : 0))) };
      return {};
    });
    const svc = new LocalModelsService({ shell, dataDir: dir, query: db.query, env: {} });
    const f = facts();
    const log = await svc.refineFacts(f, { name: "GreenGen" });
    expect(log.map((l) => [l.source, l.ok])).toEqual([
      ["local_models", true],
      ["local_people", true],
      ["local_titles", true],
      ["local_industry", true],
    ]);
    expect(f.people.find((p) => p.name === "Mandy Lam")).toMatchObject({ source: "gliner", confidence: 0.9, role: "Chief Financial Officer" });
    expect(f.model?.industries?.length).toBe(3);
  });

  it("uses no model file whose checksum isn't recorded", async () => {
    const dir = dataDir();
    fakeInstall(dir, "e5-small", false);
    const svc = new LocalModelsService({ shell: fakeShell().shell, dataDir: dir, query: fakeDb().query, env: {} });
    const e5 = svc.entry("e5-small")!;
    expect(svc.present(e5)).toBe(true);
    expect(svc.installed(e5)).toBe(false);
    expect((await svc.models()).has.embed).toBe(false);
    const v = (await svc.view()).models.find((m) => m.name === "e5-small")!;
    expect(v).toMatchObject({ present: true, installed: false });
  });

  it("refuses a download that would leave less than 10 GB free", async () => {
    const { shell, asked } = fakeShell();
    const svc = new LocalModelsService({ shell, dataDir: dataDir(), query: fakeDb().query, env: {}, freeBytes: () => 15e9 });
    // Qwen3.5 9B is 5.7 GB: 15 GB free would leave 9.3 GB.
    expect(() => svc.install("qwen3.5-9b")).toThrow(/would leave 9\.3 GB free; climbOS keeps at least 10\.0 GB free/);
    expect(asked.some((a) => a.command === "models.install")).toBe(false);
    // e5 (135 MB) still fits.
    expect(() => svc.install("e5-small")).not.toThrow();
  });

  it("refuses to remove a model while it answers", async () => {
    const dir = dataDir();
    fakeInstall(dir, "e5-small");
    let release!: () => void;
    const { shell } = fakeShell({}, (command) => (command === "models.embed" ? new Promise((r) => (release = () => r({ vectors: [[1]] }))) : { freed: 1 }));
    const svc = new LocalModelsService({ shell, dataDir: dir, query: fakeDb().query, env: {} });
    const m = await svc.models();
    const running = m.embed(["query: x"]);
    await new Promise((r) => setTimeout(r, 5));
    await expect(svc.remove("e5-small")).rejects.toThrow(/answering right now/);
    release();
    await running;
    await expect(svc.remove("e5-small")).resolves.toBe(1);
  });

  it("lets only Owners and Admins change models", async () => {
    const svc = new LocalModelsService({ shell: fakeShell().shell, dataDir: dataDir(), query: fakeDb().query, env: {} });
    expect((await modelsApi(svc, "GET", "/__climbos/models", null, { canManage: async () => false })).status).toBe(200);
    expect((await modelsApi(svc, "POST", "/__climbos/models/install", { name: "e5-small" }, { canManage: async () => false })).status).toBe(403);
    expect((await modelsApi(svc, "POST", "/__climbos/models/install", { name: "nope" }, { canManage: async () => true })).status).toBe(400);
  });
});

describe("voice input (the speech model)", () => {
  const speech = MODELS.find((m) => m.name === "parakeet-tdt-v3")!;

  it("is in the manifest with pinned checksums the shell's own test checks too", async () => {
    const { readFileSync } = await import("node:fs");
    expect(speech.kind).toBe("speech");
    expect(speech.files.map((f) => f.path)).toEqual(["preprocessor.onnx", "encoder.onnx", "decoder.onnx", "vocab.txt"]);
    const rust = readFileSync(join(__dirname, "..", "..", "..", "src-tauri", "src", "models", "mod.rs"), "utf8");
    for (const f of speech.files) {
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.hf.revision).toBe("8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce");
      expect(rust, f.path).toContain(f.sha256);
    }
  });

  it("lets anyone signed in download it and talk, with progress, and never asks for the admin check", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "voice-"));
    dirs.push(dataDir);
    const { shell, asked } = fakeShell({}, (command, p, emit) => {
      if (command === "models.install") {
        const dest = String(p.dest);
        emit({ topic: "models.progress", dest, received: Number(p.size) / 2, total: Number(p.size) });
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, "");
        truncateSync(dest, Number(p.size));
        // As the shell does once the checksum matched: without it the file is never loaded.
        writeFileSync(`${dest}.sha256`, JSON.stringify({ sha256: p.sha256, size: p.size }));
        return { downloaded: true };
      }
      if (command === "models.transcribe") return { text: "find dentists in austin", ms: 180, audioMs: 2000 };
      return {};
    });
    const models = new LocalModelsService({ shell, dataDir, query: fakeDb().query });
    const canManage = async () => false;
    const get = await modelsApi(models, "GET", "/__climbos/models/voice", undefined, { canManage });
    expect(get).toMatchObject({ status: 200, body: { available: true, installed: false, download: null } });
    expect((get.body as { size: number }).size).toBeGreaterThan(600_000_000);
    // Talking before the download is refused clearly.
    expect(await modelsApi(models, "POST", "/__climbos/models/voice/transcribe", { audio: "AAAA" }, { canManage })).toMatchObject({ status: 400, body: { message: "The speech model isn't downloaded yet." } });
    const started = await modelsApi(models, "POST", "/__climbos/models/voice/install", {}, { canManage });
    expect(started.status).toBe(202);
    await new Promise((r) => setTimeout(r, 20));
    expect((await modelsApi(models, "GET", "/__climbos/models/voice", undefined, { canManage })).body).toMatchObject({ installed: true, download: null });
    const installs = asked.filter((a) => a.command === "models.install");
    expect(installs.map((a) => a.params.sha256)).toEqual(speech.files.map((f) => f.sha256));
    expect(String(installs[1]!.params.url)).toBe(`${MODELS_BASE_URL}/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce/encoder-model.int8.onnx`);
    const t = await modelsApi(models, "POST", "/__climbos/models/voice/transcribe", { audio: "AAAAAA==", partial: true }, { canManage });
    expect(t).toEqual({ status: 200, body: { text: "find dentists in austin", ms: 180, audioMs: 2000 } });
    const call = asked.find((a) => a.command === "models.transcribe")!;
    expect(String(call.params.encoder)).toBe(join(dataDir, modelFilePath(speech, speech.files[1]!)));
    // Bad audio never reaches the shell.
    expect((await modelsApi(models, "POST", "/__climbos/models/voice/transcribe", { audio: "not base64!" }, { canManage })).status).toBe(400);
    // The admin-only routes stay admin-only.
    expect((await modelsApi(models, "POST", "/__climbos/models/install", { name: "e5-small" }, { canManage })).status).toBe(403);
  });
});

/**
 * A shell whose downloads run until the test finishes them (or a stop comes in), with progress the test sets:
 * streamed events, or answers to `models.download_progress` (the engine's poll when events are late).
 */
function heldShell() {
  const running = new Map<string, { finish: () => void; stop: () => void }>();
  const polled = new Map<string, number>();
  const started: string[] = [];
  const cancelled: string[] = [];
  let emitter: ((e: ShellEvent) => void) | null = null;
  const fake = fakeShell({}, (command, p, emit) => {
    emitter = emit;
    const dest = String(p.dest ?? "");
    if (command === "models.install") {
      started.push(dest);
      return new Promise((resolve, reject) => {
        running.set(dest, {
          finish: () => {
            mkdirSync(dirname(dest), { recursive: true });
            writeFileSync(dest, "");
            truncateSync(dest, Number(p.size));
            writeFileSync(`${dest}.sha256`, JSON.stringify({ sha256: p.sha256, size: p.size }));
            resolve({ downloaded: true });
          },
          stop: () => reject(new Error("Download stopped.")),
        });
      });
    }
    if (command === "models.cancel") {
      cancelled.push(dest);
      const r = running.get(dest);
      running.delete(dest);
      r?.stop();
      return {};
    }
    if (command === "models.download_progress") return polled.has(dest) ? { active: true, received: polled.get(dest), total: 0 } : { active: false };
    return {};
  });
  const settle = () => new Promise((r) => setTimeout(r, 5));
  return {
    ...fake,
    started,
    cancelled,
    polled,
    running: () => [...running.keys()],
    emit: (e: ShellEvent) => emitter?.(e),
    /** Finishes whichever file is downloading now. */
    async finish() {
      await settle();
      const [dest, r] = [...running.entries()][0] ?? [];
      if (!dest || !r) throw new Error("Nothing is downloading.");
      running.delete(dest);
      r.finish();
      await settle();
    },
    /** Finishes files until `name`'s download is done. */
    async finishModel(svc: LocalModelsService, name: string) {
      for (let i = 0; i < 20 && [svc.downloading(), ...svc.downloads()].some((d) => d?.name === name); i++) await this.finish();
    },
  };
}

/** A background staging download, as the model manager starts one for a candidate. */
function stage(svc: LocalModelsService, dir: string) {
  const sha = "5".repeat(64);
  const dest = join(dir, "models", "staging", "smollm3-3b", sha, "model.gguf");
  return { dest, run: svc.download({ name: "smollm3-3b", label: "SmolLM3 3B", files: [{ url: "https://huggingface.co/x/y/resolve/1/model.gguf", sha256: sha, size: 1_900_000_000, dest }], staging: true }) };
}

describe("downloads in line: people first, background work steps aside", () => {
  const speech = MODELS.find((m) => m.name === SPEECH_MODEL)!;

  it("pauses a background download at once for the voice model, starts the voice model, and never refuses the person", async () => {
    const dir = dataDir();
    const sh = heldShell();
    const svc = new LocalModelsService({ shell: sh.shell, dataDir: dir, query: fakeDb().query, env: {}, freeBytes: () => 500e9 });
    const bg = stage(svc, dir);
    await new Promise((r) => setTimeout(r, 5));
    expect(svc.downloading()).toMatchObject({ name: "smollm3-3b", priority: "background", state: "running" });

    // The mic press: the voice model's download, through the route anyone signed in may use.
    const started = await modelsApi(svc, "POST", "/__climbos/models/voice/install", {}, { canManage: async () => false });
    expect(started.status).toBe(202);
    expect(sh.cancelled).toEqual([bg.dest]);
    const paused = await bg.run.then(
      () => null,
      (e: unknown) => e,
    );
    expect(paused).toBeInstanceOf(DownloadPaused);
    expect((paused as Error).message).toBe(`Paused for ${speech.label}, which someone asked for; it resumes where it stopped after that`);
    await new Promise((r) => setTimeout(r, 5));
    expect(sh.started.at(-1)).toBe(join(dir, modelFilePath(speech, speech.files[0]!)));
    expect(svc.speechStatus()).toMatchObject({ installed: false, download: { received: 0, total: speech.files.reduce((n, f) => n + f.size, 0) }, queued: null, error: null });
    // Admin › Local AI models sees both: the person's running, the background one paused for it.
    expect(svc.downloads().map((d) => [d.name, d.state, d.pausedFor])).toEqual([
      ["parakeet-tdt-v3", "running", null],
      ["smollm3-3b", "paused", speech.label],
    ]);
    // While anything downloads, background work doesn't start; it is told why (never a person).
    await expect(stage(svc, dir).run).rejects.toThrow(`Waits for ${speech.label}, which someone asked for`);

    // Done: the line is empty, the idle listeners run (the manager resumes background work there), the pause note goes.
    let idle = 0;
    svc.onDownloadsIdle(() => idle++);
    await sh.finishModel(svc, SPEECH_MODEL);
    expect(svc.speechStatus()).toMatchObject({ installed: true, download: null });
    expect(idle).toBe(1);
    expect(svc.downloads()).toEqual([]);
    // Resumed later into the same file (the shell asks for the rest with a Range request).
    const again = stage(svc, dir);
    await new Promise((r) => setTimeout(r, 5));
    expect(sh.started.at(-1)).toBe(again.dest);
    await sh.finish();
    await again.run;
  });

  it("queues people's requests in order, each with its place and the download ahead, and stops one on request", async () => {
    const dir = dataDir();
    const sh = heldShell();
    const svc = new LocalModelsService({ shell: sh.shell, dataDir: dir, query: fakeDb().query, env: {}, freeBytes: () => 500e9 });
    svc.install("e5-small");
    svc.install("gliner-multi");
    svc.installSpeech();
    svc.installSpeech(); // asked twice: still one download
    await new Promise((r) => setTimeout(r, 5));
    expect(svc.downloads().map((d) => [d.name, d.state, d.position])).toEqual([
      ["e5-small", "running", null],
      ["gliner-multi", "queued", 1],
      ["parakeet-tdt-v3", "queued", 2],
    ]);
    sh.emit({ topic: "models.progress", dest: sh.running()[0]!, received: 1000, total: 0 });
    expect(svc.speechStatus().queued).toMatchObject({ position: 2, ahead: { label: MODELS.find((m) => m.name === "e5-small")!.label, received: 1000 } });
    // The manager's view says where a waiting model stands.
    await sh.finishModel(svc, "e5-small");
    expect(svc.downloads().map((d) => [d.name, d.state, d.position])).toEqual([
      ["gliner-multi", "running", null],
      ["parakeet-tdt-v3", "queued", 1],
    ]);
    // Cancel while waiting: out of the line, the running one carries on.
    const cancelled = await modelsApi(svc, "POST", "/__climbos/models/voice/cancel", {}, { canManage: async () => false });
    expect(cancelled).toMatchObject({ status: 200, body: { queued: null, download: null, installed: false } });
    expect(svc.downloads().map((d) => d.name)).toEqual(["gliner-multi"]);
    // Cancel while running: the shell is told to stop (it keeps the partial file).
    svc.installSpeech();
    await sh.finishModel(svc, "gliner-multi");
    await new Promise((r) => setTimeout(r, 5));
    const dest = sh.running()[0]!;
    await modelsApi(svc, "POST", "/__climbos/models/voice/cancel", {}, { canManage: async () => false });
    expect(sh.cancelled).toEqual([dest]);
    await new Promise((r) => setTimeout(r, 5));
    expect(svc.speechStatus()).toMatchObject({ download: null, queued: null, error: null });
    // A person's stop isn't an error the panel shows.
    expect((await svc.view()).installing).toBeNull();
    // Background work asked while people wait would be refused, not queued ahead of them.
    expect(svc.downloadBusy()).toBe(false);
  });

  it("moves the bar inside a big file: bytes polled from the shell when no event came, with speed, time left and a slow note", async () => {
    const dir = dataDir();
    const sh = heldShell();
    const svc = new LocalModelsService({ shell: sh.shell, dataDir: dir, query: fakeDb().query, env: {}, freeBytes: () => 500e9 });
    svc.installSpeech();
    await new Promise((r) => setTimeout(r, 5));
    const first = sh.running()[0]!;
    // The preprocessor first (small), then the 652 MB encoder: no events at all, only the poll.
    await sh.finish();
    const encoder = sh.running()[0]!;
    expect(encoder).not.toBe(first);
    const before = speech.files[0]!.size;
    sh.polled.set(encoder, 100_000_000);
    await new Promise((r) => setTimeout(r, 1100));
    expect(svc.speechStatus().download!.received).toBe(before + 100_000_000);
    sh.polled.set(encoder, 200_000_000);
    await new Promise((r) => setTimeout(r, 1050));
    const s = svc.speechStatus().download!;
    expect(s.received).toBe(before + 200_000_000);
    expect(s.bytesPerSecond).toBeGreaterThan(40_000_000);
    expect(s.secondsLeft).toBeGreaterThan(0);
    expect(s.slow).toBe(false);
    expect(sh.asked.filter((a) => a.command === "models.download_progress").every((a) => a.params.dest === encoder || a.params.dest === first)).toBe(true);
    await svc.cancelSpeech();
  }, 10_000);
});

describe("a download that stops on an error", () => {
  it("says why in plain words, on the model and on the voice panel, never the raw error", async () => {
    const dir = dataDir();
    const { shell } = fakeShell({}, (command) => {
      if (command === "models.install") throw new Error("The model download broke off: error decoding response body: connection reset");
      return {};
    });
    const svc = new LocalModelsService({ shell, dataDir: dir, query: fakeDb().query, env: {}, freeBytes: () => 500e9 });
    svc.installSpeech();
    for (let i = 0; i < 50 && svc.downloadBusy(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(svc.downloadFailures()).toMatchObject([{ name: SPEECH_MODEL, reason: "Download stopped: the connection dropped." }]);
    expect(svc.speechStatus().error).toBe("Download stopped: the connection dropped.");
    // Tried again: the old reason goes.
    svc.forgetFailure(SPEECH_MODEL);
    expect(svc.speechStatus().error).toBeNull();
  });

  it("words the usual causes plainly", async () => {
    const { stopReason } = await import("./service");
    expect(stopReason("The model download failed (HTTP 404).")).toBe("the server answered with an error (HTTP 404)");
    expect(stopReason("The model download didn't match its checksum (1 of 2 bytes); it was deleted.")).toBe("the file didn't match its checksum, so it was deleted");
    expect(stopReason("gemma 4 12b isn't downloaded: it keeps at least 10.0 GB free.")).toBe("there isn't enough free disk space (climbOS keeps 10 GB free)");
    expect(stopReason("Download stopped.")).toBe("it was stopped");
  });
});
