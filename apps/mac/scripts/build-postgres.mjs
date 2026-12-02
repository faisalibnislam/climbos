// Builds PostgreSQL for climbOS for Mac from the source tarball we already downloaded and checked, and copies the
// pieces the app ships into src-tauri/postgres/ (git-ignored; bundled as a Tauri resource, signed by signing.mjs).
// Modelled on Postgres.app's build recipe (MIT): a plain configure + make, no optional libraries the app doesn't need.
//
//   node scripts/build-postgres.mjs [--force] [--no-copy]
//
// --force     rebuild even when the cache has this exact build
// --no-copy   build into the cache only (tests use the cache directly)
//
// The source is ~/Library/Caches/climbos/postgres-src/postgresql-<version>.tar.bz2 with its .sha256 beside it. This
// script never downloads anything: if the tarball is missing it stops and says so.
//
// The build lands in ~/Library/Caches/climbos/postgres-<version>-<hash>/ (hash of the tarball and the build recipe), so
// it runs once per Postgres minor version and recipe change. Every Mach-O we ship refers to its libraries by
// @loader_path, so the folder works from anywhere (inside the .app, the cache, a test's temp dir).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, cpus } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const PG_VERSION = "19.0";
/** Bump when the configure flags or the copy list change, so the cache is rebuilt. */
const RECIPE = 2;

const mac = join(dirname(fileURLToPath(import.meta.url)), "..");
const cacheRoot = join(homedir(), "Library", "Caches", "climbos");
export const SOURCE = join(cacheRoot, "postgres-src", `postgresql-${PG_VERSION}.tar.bz2`);
export const SHIPPED = join(mac, "src-tauri", "postgres");

/**
 * Configure flags: Apple silicon, the macOS the app needs, nothing we don't use. zlib is the system's (pg_dump's
 * compression). LZ4 is linked in statically: PGlite stores compressed values (its catalog included) with LZ4, and native
 * Postgres opens a PGlite data folder as it is (the one-time move, src-tauri/src/postgres_move.rs) only if it reads them.
 * The static library comes from Homebrew's lz4 (BSD-2-Clause), so nothing extra ships.
 */
export const LZ4_PREFIX = process.env.CLIMBOS_LZ4_PREFIX ?? "/opt/homebrew/opt/lz4";
const CONFIGURE = [
  "--without-readline",
  "--without-icu",
  "--without-openssl",
  "--with-lz4",
  "--without-zstd",
  "--without-libxml",
  "--without-gssapi",
  "--without-ldap",
  "--without-pam",
  "--without-perl",
  "--without-python",
  "--without-tcl",
  "--disable-nls",
  "--disable-debug",
  "--disable-cassert",
];
const MIN_MACOS = "26.0";

/** Programs we ship. pg_upgrade also runs pg_dumpall, psql, pg_controldata and pg_resetwal from the new version's bin. */
export const SHIPPED_BINS = ["postgres", "initdb", "pg_ctl", "pg_dump", "pg_dumpall", "pg_restore", "pg_upgrade", "psql", "pg_controldata", "pg_resetwal"];

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

export function buildDir() {
  if (!existsSync(SOURCE)) throw new Error(`The Postgres source isn't at ${SOURCE}. It is downloaded once with the owner's OK; this script never downloads.`);
  const want = readFileSync(`${SOURCE}.sha256`, "utf8").trim().split(/\s+/)[0];
  const got = sha256File(SOURCE);
  if (want !== got) throw new Error(`The Postgres source doesn't match its checksum (expected ${want}, got ${got}). Not building from it.`);
  const lz4 = existsSync(`${LZ4_PREFIX}/lib/liblz4.a`) ? sha256File(`${LZ4_PREFIX}/lib/liblz4.a`).slice(0, 16) : "none";
  const hash = createHash("sha256").update(`${got}\n${RECIPE}\n${lz4}\n${CONFIGURE.join(" ")}\n${MIN_MACOS}\n${process.arch}`).digest("hex").slice(0, 12);
  return join(cacheRoot, `postgres-${PG_VERSION}-${hash}`);
}

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ["ignore", "inherit", "inherit"], ...opts });
const out = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" });

export function buildPostgres({ force = false, log = console.log } = {}) {
  const prefix = buildDir();
  if (!force && existsSync(join(prefix, ".complete"))) return { prefix, built: false };
  rmSync(prefix, { recursive: true, force: true });
  // Postgres's makefiles don't cope with spaces in paths (the system temp folder can have them).
  mkdirSync(cacheRoot, { recursive: true });
  const work = mkdtempSync(join(cacheRoot, "pg-build-"));
  const t0 = Date.now();
  try {
    log(`Extracting PostgreSQL ${PG_VERSION} into ${work}`);
    run("tar", ["-xjf", SOURCE, "-C", work]);
    const src = join(work, `postgresql-${PG_VERSION}`);
    // Keep Homebrew out: only the system's compiler, SDK and zlib.
    const env = {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR ?? "/tmp",
      MACOSX_DEPLOYMENT_TARGET: MIN_MACOS,
      CC: "/usr/bin/clang",
      CFLAGS: `-O2 -arch arm64 -mmacosx-version-min=${MIN_MACOS}`,
      // A folder holding only LZ4's static library, so -llz4 links it in rather than Homebrew's dylib.
      LDFLAGS: `-arch arm64 -mmacosx-version-min=${MIN_MACOS} -L${join(work, "lz4-static")}`,
      PKG_CONFIG: "/usr/bin/false",
      LZ4_CFLAGS: `-I${LZ4_PREFIX}/include`,
      LZ4_LIBS: "-llz4",
    };
    if (!existsSync(`${LZ4_PREFIX}/lib/liblz4.a`)) throw new Error(`LZ4's static library isn't at ${LZ4_PREFIX}/lib/liblz4.a (brew install lz4, or set CLIMBOS_LZ4_PREFIX).`);
    mkdirSync(join(work, "lz4-static"), { recursive: true });
    cpSync(`${LZ4_PREFIX}/lib/liblz4.a`, join(work, "lz4-static", "liblz4.a"));
    log("Configuring");
    run("./configure", [`--prefix=${prefix}`, ...CONFIGURE], { cwd: src, env, stdio: ["ignore", "ignore", "inherit"] });
    const jobs = String(Math.max(2, cpus().length - 2));
    log(`Compiling with ${jobs} jobs`);
    run("make", ["-s", "-j", jobs, "world-bin"], { cwd: src, env, stdio: ["ignore", "ignore", "inherit"] });
    log("Installing");
    run("make", ["-s", "install"], { cwd: src, env, stdio: ["ignore", "ignore", "inherit"] });
    run("make", ["-s", "-C", "contrib/pg_trgm", "install"], { cwd: src, env, stdio: ["ignore", "ignore", "inherit"] });
    writeFileSync(join(prefix, ".complete"), JSON.stringify({ version: PG_VERSION, recipe: RECIPE, builtAt: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000) }));
    log(`Built in ${Math.round((Date.now() - t0) / 1000)} s: ${prefix}`);
    return { prefix, built: true };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function isMachO(file) {
  try {
    const b = readFileSync(file).subarray(0, 4);
    const m = b.readUInt32BE(0);
    return m === 0xcffaedfe || m === 0xfeedfacf || m === 0xcafebabe;
  } catch {
    return false;
  }
}

function walk(dir) {
  const files = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) files.push(...walk(p));
    else if (e.isFile()) files.push(p);
  }
  return files;
}

/** The library directory Postgres was configured with ("lib" or "lib/postgresql", depending on the prefix's name). */
function pkgLibDir(prefix) {
  return out(join(prefix, "bin", "pg_config"), ["--pkglibdir"]).trim();
}

/**
 * Copies the runtime into `dest`: bin (SHIPPED_BINS), lib (libpq and the server's modules, pg_trgm among them), share
 * (catalog files, time zones, text search data, extension scripts). Then every Mach-O's references to the build
 * prefix become @loader_path-relative and it gets an ad-hoc signature (release builds re-sign with Developer ID).
 */
export function copyRuntime(prefix, dest = SHIPPED, { log = console.log } = {}) {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(join(dest, "bin"), { recursive: true });
  for (const b of SHIPPED_BINS) cpSync(join(prefix, "bin", b), join(dest, "bin", b));
  const libRel = relative(prefix, pkgLibDir(prefix));
  const shareRel = relative(prefix, out(join(prefix, "bin", "pg_config"), ["--sharedir"]).trim());
  // libpq (pg_dump, pg_restore, psql, pg_upgrade, libpqwalreceiver link it).
  mkdirSync(join(dest, "lib"), { recursive: true });
  for (const f of readdirSync(join(prefix, "lib"))) {
    if (/^libpq\.\d+\.dylib$/.test(f)) cpSync(join(prefix, "lib", f), join(dest, "lib", f));
  }
  // The server's loadable modules (only .dylib: no static libraries, headers or pkgconfig).
  mkdirSync(join(dest, libRel), { recursive: true });
  for (const f of readdirSync(join(prefix, libRel))) {
    if (f.endsWith(".dylib") && !/^lib(pq|ecpg|pgtypes)/.test(f)) cpSync(join(prefix, libRel, f), join(dest, libRel, f));
  }
  cpSync(join(prefix, shareRel), join(dest, shareRel), { recursive: true });
  rmSync(join(dest, shareRel, "doc"), { recursive: true, force: true });
  rmSync(join(dest, shareRel, "man"), { recursive: true, force: true });

  // Relocate: absolute references into the prefix become @loader_path-relative.
  const machos = walk(dest).filter(isMachO);
  for (const file of machos) {
    const refs = out("otool", ["-L", file]).split("\n").slice(1).map((l) => l.trim().split(" (")[0]).filter(Boolean);
    const id = file.endsWith(".dylib") ? out("otool", ["-D", file]).split("\n")[1]?.trim() : undefined;
    const args = [];
    if (id && id.startsWith(prefix)) args.push("-id", `@rpath/${id.split("/").pop()}`);
    for (const ref of refs) {
      if (!ref.startsWith(prefix)) continue;
      const target = join(dest, relative(prefix, ref));
      args.push("-change", ref, `@loader_path/${relative(dirname(file), target)}`);
    }
    if (args.length) execFileSync("install_name_tool", [...args, file], { stdio: ["ignore", "ignore", "inherit"] });
    execFileSync("codesign", ["--force", "--sign", "-", file], { stdio: ["ignore", "ignore", "ignore"] });
    chmodSync(file, statSync(file).mode | 0o755);
  }
  // Nothing may still point at the build folder or Homebrew.
  const bad = [];
  for (const file of machos) {
    for (const ref of out("otool", ["-L", file]).split("\n").slice(1)) {
      const r = ref.trim();
      if (r.startsWith(prefix) || r.startsWith("/opt/homebrew") || r.startsWith("/usr/local")) bad.push(`${relative(dest, file)} -> ${r}`);
    }
  }
  if (bad.length) throw new Error(`Postgres files still refer to libraries outside the bundle:\n${bad.join("\n")}`);
  const bytes = walk(dest).reduce((n, f) => n + statSync(f).size, 0);
  log(`Copied ${machos.length} programs and libraries, ${Math.round(bytes / 1e6)} MB, to ${dest}`);
  return { dest, machos: machos.map((f) => relative(dest, f)), bytes, libDir: libRel, shareDir: shareRel };
}

/** Every Mach-O in a shipped Postgres folder (signing.mjs signs each one). */
export function postgresMachOs(dir = SHIPPED) {
  return existsSync(dir) ? walk(dir).filter(isMachO) : [];
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { prefix } = buildPostgres({ force: process.argv.includes("--force") });
    if (!process.argv.includes("--no-copy")) copyRuntime(prefix);
    console.log(prefix);
  } catch (e) {
    console.error(String(e instanceof Error ? e.message : e));
    process.exit(1);
  }
}
