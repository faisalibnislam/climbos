import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MODELS, modelFilePath, MODELS_BASE_URL } from "@climbos/leads/models";
import type { WebsiteFacts } from "@climbos/leads";
import type { ShellClient, ShellEvent } from "../shell";
import { modelsApi } from "./api";
import { LocalModelsService, modelsBaseUrl } from "./service";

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
    expect(() => svc.install("gliner-multi")).toThrow(/downloading/);
    await new Promise((r) => setTimeout(r, 80));
    const v = await svc.view();
    expect(v.installing).toBeNull();
    expect(v.models.find((m) => m.name === "e5-small")!.installed).toBe(true);
    expect(v.models.find((m) => m.name === "qwen3-4b")!.forThisMac).toBe(false);
    const urls = asked.filter((a) => a.command === "models.install").map((a) => a.params.url);
    expect(urls).toEqual(MODELS[0]!.files.map((f) => `${MODELS_BASE_URL}/${f.hf.repo}/resolve/${f.hf.revision}/${f.hf.file}`));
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
