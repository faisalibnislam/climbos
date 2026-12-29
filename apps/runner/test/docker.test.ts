// The runner's image is built from a whitelist: a folder the Dockerfile copies but the whitelist leaves out breaks the next deploy,
// and a workspace package the runner needs but the Dockerfile leaves out makes the runner crash on boot.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const root = new URL("../../../", import.meta.url);

const copied = () => [...read("Dockerfile").matchAll(/^COPY\s+(?!--from)(.+)\s+\S+\s*$/gm)].flatMap((m) => m[1]!.trim().split(/\s+/));
const allowed = () => read("Dockerfile.dockerignore").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("!")).map((l) => l.slice(1));

type Manifest = { name: string; dependencies?: Record<string, string> };

// Every workspace package by name, with the folder it lives in.
function workspace(): Map<string, { folder: string; manifest: Manifest }> {
  const found = new Map<string, { folder: string; manifest: Manifest }>();
  for (const group of ["packages", "apps"]) {
    for (const entry of readdirSync(new URL(`${group}/`, root), { withFileTypes: true })) {
      const file = new URL(`${group}/${entry.name}/package.json`, root);
      if (!entry.isDirectory() || !existsSync(file)) continue;
      const manifest = JSON.parse(readFileSync(file, "utf8")) as Manifest;
      found.set(manifest.name, { folder: `${group}/${entry.name}`, manifest });
    }
  }
  return found;
}

// The runner plus every workspace package it needs at run time, followed down (scenes → email and so on).
function runnerFolders(): string[] {
  const all = workspace();
  const folders = new Set<string>();
  const visit = (name: string) => {
    const pkg = all.get(name);
    if (!pkg || folders.has(pkg.folder)) return;
    folders.add(pkg.folder);
    for (const [dep, version] of Object.entries(pkg.manifest.dependencies ?? {})) if (version.startsWith("workspace:")) visit(dep);
  };
  visit("@climbos/runner");
  return [...folders].sort();
}

test("every folder the Dockerfile copies is let through by Dockerfile.dockerignore", () => {
  expect(copied()).toContain("packages/errors");
  expect(copied().filter((path) => !allowed().includes(path))).toEqual([]);
});

test("every workspace package the runner needs, followed down, is copied into the image and let through", () => {
  const needed = runnerFolders();
  expect(needed).toContain("packages/email");
  expect(needed).toContain("apps/runner");
  expect(needed.filter((folder) => !copied().includes(folder))).toEqual([]);
  expect(needed.filter((folder) => !allowed().includes(folder))).toEqual([]);
});

test("a test's own process is started from files that are in the image, the way the runner itself is", () => {
  expect(read("start.sh")).toMatch(/ node --import tsx src\/server\.ts\s*$/);
  // It gets the same options (crew.ts), so the loader has to be installed without the development packages.
  expect((JSON.parse(read("package.json")) as Manifest).dependencies).toHaveProperty("tsx");
  expect(read("src/crew.ts")).toContain('new URL("./child.ts", import.meta.url)');
  expect(existsSync(new URL("../src/child.ts", import.meta.url))).toBe(true);
  expect(read("Dockerfile.dockerignore")).not.toMatch(/src|child/);
});

test("whisper is built from files with a checksum, and the runner is told where it is", () => {
  const file = read("Dockerfile");
  expect([...file.matchAll(/^ADD --checksum=sha256:[0-9a-f]{64} (?:--chmod=644 )?https:/gm)]).toHaveLength(2);
  expect(file.match(/^ADD /gm)).toHaveLength(2);
  expect(file).toMatch(/^COPY --from=whisper .*whisper-cli .*ggml-base\.bin .*jfk\.wav \/opt\/whisper\/$/m);
  expect(file).toContain("WHISPER_BIN=/opt/whisper/whisper-cli WHISPER_MODEL=/opt/whisper/ggml-base.bin");
});
