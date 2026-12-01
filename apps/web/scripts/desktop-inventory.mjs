#!/usr/bin/env node
// Stage 4 inventory: every page, layout, route handler and server action under
// apps/web/src/app, by builder area, with what each needs to move to the
// desktop bundle (docs/stage4-conversion.md). Re-run it to see progress:
//
//   node apps/web/scripts/desktop-inventory.mjs > docs/stage4-inventory.md
//
// The marks come from reading the source, so treat "needs engine" as "look
// here first", not a verdict:
//   moved      a page.desktop.tsx / layout.desktop.tsx / route.desktop.ts (the window's
//              version of a route handler) exists, or the action has a twin
//   as-is      nothing server-only found: opt the page in, give its actions twins
//   engine     uses the service role, secrets, Node modules, other websites or
//              background work inline: needs an engine endpoint or a queued job
//   web-only   the public website (stays in Next.js for climbos.app)
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(web, "src");
const app = join(src, "app");

const AREAS = ["Leads", "Outreach", "Grow", "Engage and Understand", "Settings and Admin", "Web-only"];

/** The builder area for a path under src/app (pages) or an actions file name. */
function areaOf(rel) {
  const p = rel.replace(/\\/g, "/");
  if (/^(\(site\)|docs|l|p|t|u|sign-in|auth|invite|dev|api\/(webhooks|v1|mcp|health))(\/|$)/.test(p) || /^(demo|polish)-actions/.test(p)) return "Web-only";
  if (/^app\/\[slug\]\/leads|^(leads|leads-enrich|crm|deal|duplicates|directory|intent|hold)-actions|^api\/search/.test(p)) return "Leads";
  if (/^app\/\[slug\]\/outreach|^outreach/.test(p)) return "Outreach";
  if (/^app\/\[slug\]\/(plan|ads|partners)|^(audit|ads|partner|advisor|social)-actions|^api\/connections\/(google-ads|meta-ads|social|bluesky)/.test(p)) return "Grow";
  if (/^app\/\[slug\]\/(journeys|pages|measure|money|forecast|insights|experiments|approvals|notifications|ask|calendar|runs|team)|^(journey|content|page|measure|money|insights|experiment|notification|run|ai)-actions|^api\/connections\/(google|shopify|stripe|woocommerce|livoform)/.test(p)) return "Engage and Understand";
  if (/^app\/\[slug\]\/settings|^admin|^onboarding|^workspaces|^(team|account|admin|admin-directory|admin-setup|billing|user-settings)-actions|^api\/(admin|connections\/mailbox)/.test(p)) return "Settings and Admin";
  if (/^app(\/\[slug\])?\/?[^/]*$|^app\/@sidebar|^(shell|actions)-actions|^actions\.ts|^shell-actions/.test(p)) return "Shared shell";
  return "Shared shell";
}

const SERVER_ONLY = [
  [/@\/lib\/supabase\/admin|createAdminClient/, "service role"],
  [/from "node:|from "(fs|crypto|net|dns|child_process)"/, "Node modules"],
  [/@\/lib\/secrets|connection_secret|platform_secrets/, "secrets"],
  [/\bfetch\(\s*[`"']https?:/, "other websites"],
  [/process\.env\.(?!NEXT_PUBLIC_|NODE_ENV)[A-Z_]+/, "server settings"],
  [/@\/lib\/(leads-enrich|lead-import|ai)"|runAi\(|enrichCompanyInline|findLocalBusinesses|@\/lib\/push"|web-push|@\/lib\/polar|@\/lib\/svix|after\(/, "inline network or AI work"],
];

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const read = (f) => readFileSync(f, "utf8");
const files = walk(app);

/** Server-only reasons in a folder's own files (the page or layout and the components beside it, not subfolders). */
function folderReasons(dir) {
  const reasons = new Set();
  for (const f of readdirSync(dir)) {
    if (!/\.(ts|tsx)$/.test(f) || /\.test\.|\.desktop\./.test(f) || statSync(join(dir, f)).isDirectory()) continue;
    const code = read(join(dir, f));
    if (/^\s*["']use server["']/.test(code)) continue;
    for (const [re, why] of SERVER_ONLY) if (re.test(code)) reasons.add(why);
  }
  return [...reasons];
}

/** "use server" modules a folder's files import, with the names they use. */
function actionsUsed(dir) {
  const used = new Map();
  for (const f of readdirSync(dir)) {
    if (!/\.(ts|tsx)$/.test(f) || /\.test\./.test(f)) continue;
    const code = read(join(dir, f));
    for (const m of code.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']([^"']*actions[^"']*)["']/g)) {
      const names = m[1].split(",").map((s) => s.trim()).filter((s) => s && !s.startsWith("type "));
      if (!names.length) continue;
      const key = m[2].replace(/^@\/app\//, "").replace(/^\.\//, `${relative(app, dir)}/`);
      used.set(key, [...new Set([...(used.get(key) ?? []), ...names])]);
    }
  }
  return used;
}

function routeOf(rel) {
  const segs = rel.split("/").filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith("@"));
  return `/${segs.join("/")}`.replace(/\/$/, "") || "/";
}

// ---- pages and layouts ----
const rows = [];
for (const f of files) {
  const base = f.split("/").pop();
  if (base !== "page.tsx" && base !== "layout.tsx" && base !== "route.ts") continue;
  const dir = dirname(f);
  const rel = relative(app, dir).replace(/\\/g, "/");
  if (rel.includes("@sidebar")) continue;
  const kind = base === "page.tsx" ? "page" : base === "layout.tsx" ? "layout" : "route";
  const area = areaOf(rel);
  const twin = join(dir, kind === "page" ? "page.desktop.tsx" : kind === "layout" ? "layout.desktop.tsx" : "route.desktop.ts");
  const reasons = folderReasons(dir);
  let mark;
  if (area === "Web-only") mark = "web-only";
  else if (existsSync(twin)) mark = "moved";
  else if (kind === "route") mark = "engine";
  else mark = reasons.length ? "engine" : "as-is";
  const actions = [...actionsUsed(dir).entries()].map(([k, v]) => `${k.replace(/\.ts$/, "")}: ${v.join(", ")}`);
  rows.push({ area, kind, route: routeOf(rel), mark, reasons, actions });
}

// ---- server actions ----
const actionRows = [];
for (const f of files) {
  if (!/\.(ts|tsx)$/.test(f) || /\.test\.|\.desktop\./.test(f)) continue;
  const code = read(f);
  if (!/^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use server["']/.test(code)) continue;
  const rel = relative(app, f).replace(/\\/g, "/");
  const area = areaOf(rel);
  const twinFile = f.replace(/\.(ts|tsx)$/, ".desktop.ts");
  const twin = existsSync(twinFile) ? read(twinFile) : "";
  const asIs = (/DESKTOP_AS_IS\s*=\s*\[([^\]]*)\]/.exec(twin)?.[1] ?? "").match(/[\w$]+/g) ?? [];
  // Each exported action's own body, roughly: from its export to the next one.
  const parts = code.split(/(?=^export\s+async\s+function\s)/m);
  const header = parts[0];
  for (const part of parts.slice(1)) {
    const name = /^export\s+async\s+function\s+([\w$]+)/.exec(part)?.[1];
    if (!name) continue;
    const reasons = new Set();
    for (const [re, why] of SERVER_ONLY) if (re.test(part)) reasons.add(why);
    // Imports from server-only modules (one level: the import line itself names one) that the action calls.
    for (const m of header.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
      const line = m[0];
      const hit = SERVER_ONLY.find(([re]) => re.test(line)) ?? (/@\/lib\/(outreach-|sending-domains|commerce-connect|ads-connect|google|social|livoform|platform-keys|admin|jobs)/.test(m[2]) ? [null, "server helpers (check)"] : null);
      if (!hit) continue;
      const names = m[1].split(",").map((x) => x.trim().split(/\s+as\s+/).pop()).filter((x) => x && /^[\w$]+$/.test(x));
      if (names.some((n) => new RegExp(`\\b${n}\\(`).test(part))) reasons.add(hit[1]);
    }
    const moved = asIs.includes(name) || new RegExp(`export\\s+(async\\s+)?function\\s+${name}\\b|export\\s+const\\s+${name}\\b`).test(twin);
    actionRows.push({ area, file: rel, name, mark: moved ? "moved" : area === "Web-only" ? "web-only" : reasons.size ? "engine" : "as-is", reasons: [...reasons] });
  }
}

// ---- output ----
const order = [...AREAS.slice(0, 5), "Shared shell", "Web-only"];
const count = (list, area, mark) => list.filter((r) => r.area === area && (!mark || r.mark === mark)).length;
const out = [];
out.push("# Stage 4 inventory");
out.push("");
out.push("Generated by `node apps/web/scripts/desktop-inventory.mjs > docs/stage4-inventory.md`; re-run it after converting. Marks: **moved** (has its `.desktop` twin), **as-is** (nothing server-only found in its folder: opt it in and give its actions twins), **engine** (service role, secrets, Node modules, other websites, server settings or inline network/AI work found: needs an engine endpoint or a queued job), **web-only** (public website, stays in Next.js). The scan reads only each folder's own files and each action's own body, so \"as-is\" pages can still hit an unconverted action or a lib helper that needs the engine; check in the window.");
out.push("");
out.push("| Area | Pages | Layouts | Route handlers | Actions | Moved | As-is | Engine |");
out.push("|---|---|---|---|---|---|---|---|");
for (const a of order) {
  const all = [...rows, ...actionRows];
  out.push(`| ${a} | ${rows.filter((r) => r.area === a && r.kind === "page").length} | ${rows.filter((r) => r.area === a && r.kind === "layout").length} | ${rows.filter((r) => r.area === a && r.kind === "route").length} | ${actionRows.filter((r) => r.area === a).length} | ${count(all, a, "moved")} | ${count(all, a, "as-is")} | ${count(all, a, "engine")} |`);
}
for (const a of order) {
  out.push("");
  out.push(`## ${a}`);
  const pr = rows.filter((r) => r.area === a).sort((x, y) => x.route.localeCompare(y.route) || x.kind.localeCompare(y.kind));
  if (pr.length) {
    out.push("");
    out.push("| Route | Kind | Mark | Why | Actions it imports |");
    out.push("|---|---|---|---|---|");
    for (const r of pr) out.push(`| \`${r.route}\` | ${r.kind} | ${r.mark} | ${r.reasons.join(", ")} | ${r.actions.join("; ").replace(/\|/g, "\\|")} |`);
  }
  const ar = actionRows.filter((r) => r.area === a).sort((x, y) => x.file.localeCompare(y.file) || x.name.localeCompare(y.name));
  if (ar.length) {
    out.push("");
    out.push("| Action file | Action | Mark | Why |");
    out.push("|---|---|---|---|");
    for (const r of ar) out.push(`| \`${r.file}\` | ${r.name} | ${r.mark} | ${r.reasons.join(", ")} |`);
  }
}
process.stdout.write(`${out.join("\n")}\n`);
