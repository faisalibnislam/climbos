#!/usr/bin/env node
// The quality gate's page snapshots (docs/mac-architecture-plan.md stage 2b).
//
// Saves a company's public pages so the evaluation (evaluate.ts) runs offline,
// and prints their visible text so a person can write down the right answers
// in truth.json. Pages are stored with scripts, styles, SVG and comments
// stripped (JSON-LD kept), gzipped. A page that builds itself in the browser
// is saved as Google Chrome shows it (headless --dump-dom).
//
//   node packages/leads/quality/snapshot.mjs <slug> <url> [<url> ...] [--render]
//   node packages/leads/quality/snapshot.mjs --text <slug> [maxChars]
//   node packages/leads/quality/snapshot.mjs --check
//
// robots.txt is respected for ClimbosBot; disallowed pages are skipped.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { parseDocument } from "htmlparser2";
import robotsParser from "robots-parser";

const HERE = dirname(fileURLToPath(import.meta.url));
const COMPANIES = join(HERE, "companies");
const UA = "ClimbosBot/1.0 (+https://climbos.app/bot)";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SENIORITIES = ["owner", "founder", "c_suite", "partner", "vp", "head", "director", "manager", "senior", "staff", "entry", "intern"];
const DEPARTMENTS = ["executive", "sales", "marketing", "engineering", "product", "design", "operations", "finance", "human_resources", "information_technology", "customer_success", "legal", "education", "medical", "other"];
const SIGNALS = ["funding", "expansion", "leadership", "launch", "partnership", "hiring", "other"];

export function stripHtml(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b(?![^>]*application\/ld\+json)[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, "<svg></svg>")
    .replace(/<(link|meta)\b[^>]*\b(rel=["']?(preload|prefetch|modulepreload|stylesheet|dns-prefetch|preconnect|icon|apple-touch-icon))[^>]*>/gi, "")
    .replace(/\s(style|srcset|sizes|data-[\w-]+)=("[^"]*"|'[^']*')/gi, "")
    .replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, "data:,")
    .replace(/\n\s*\n+/g, "\n");
}

const BLOCK = new Set(["p", "div", "section", "article", "li", "ul", "ol", "tr", "td", "th", "br", "header", "footer", "nav", "main", "aside", "figure", "figcaption", "blockquote", "dd", "dt", "h1", "h2", "h3", "h4", "h5", "h6", "a", "span", "strong", "b", "em", "small", "label", "button"]);
const SKIP = new Set(["script", "style", "noscript", "svg", "template", "head"]);

/** Visible text with one line per block, headings marked "## ", for writing down the right answers. */
export function visibleText(html, { forLabels = false } = {}) {
  const doc = parseDocument(html);
  const skip = forLabels ? new Set([...SKIP, "nav", "header", "footer", "form", "select"]) : SKIP;
  const out = [];
  let line = "";
  const flush = () => {
    const t = line.replace(/\s+/g, " ").trim();
    if (t) out.push(t);
    line = "";
  };
  const walk = (n) => {
    if (n.type === "text") return void (line += n.data.replace(/&nbsp;/g, " "));
    if (n.type !== "tag" && n.type !== "root") return;
    if (n.type === "tag" && skip.has(n.name)) return;
    const block = n.type === "tag" && BLOCK.has(n.name);
    if (block) flush();
    if (n.type === "tag" && /^h[1-6]$/.test(n.name)) line += "## ";
    if (n.type === "tag" && n.name === "img" && n.attribs?.alt) line += ` [img: ${n.attribs.alt}] `;
    for (const c of n.children ?? []) walk(c);
    if (block) flush();
  };
  walk(doc);
  flush();
  if (!forLabels) return out.filter((l, i) => l !== out[i - 1]).join("\n");
  const seen = new Set();
  // Only long lines (repeated blurbs) are dropped; short repeated lines are titles ("Partner") and stay.
  return out.filter((l, i) => l !== out[i - 1] && (l.length < 60 || (seen.has(l) ? false : (seen.add(l), true)))).join("\n");
}

function kindOf(url) {
  const p = new URL(url).pathname.toLowerCase();
  if (p === "/" || p === "") return "home";
  if (/team|people|staff|leadership|management|board|partners|attorneys|lawyers|our-|who-we-are|meet/.test(p)) return "team";
  if (/about|company|story/.test(p)) return "about";
  if (/news|press|blog|media|insights|updates/.test(p)) return "news";
  if (/contact|impressum|imprint/.test(p)) return "contact";
  return "page";
}

async function robotsFor(origin) {
  try {
    const r = await fetch(`${origin}/robots.txt`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(8000) });
    const body = r.ok ? await r.text() : "";
    return robotsParser(`${origin}/robots.txt`, body);
  } catch {
    return robotsParser(`${origin}/robots.txt`, "");
  }
}

function render(url) {
  return new Promise((resolve) => {
    execFile(
      CHROME,
      ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-agent=${UA}`, "--virtual-time-budget=10000", "--dump-dom", url],
      { maxBuffer: 30 * 1024 * 1024, timeout: 45_000 },
      (err, stdout) => resolve(err ? null : stdout),
    );
  });
}

async function snapshot(slug, urls, forceRender) {
  const dir = join(COMPANIES, slug, "pages");
  mkdirSync(dir, { recursive: true });
  const indexFile = join(COMPANIES, slug, "pages.json");
  const index = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, "utf8")) : [];
  for (const url of urls) {
    const origin = new URL(url).origin;
    const robots = await robotsFor(origin);
    if (robots.isAllowed(url, "ClimbosBot") === false) {
      console.error(`skipped (robots.txt): ${url}`);
      continue;
    }
    let html = null;
    let finalUrl = url;
    let rendered = false;
    try {
      const r = await fetch(url, { headers: { "user-agent": UA, accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(15000) });
      if (r.ok) {
        html = await r.text();
        finalUrl = r.url || url;
      } else console.error(`HTTP ${r.status}: ${url}`);
    } catch (e) {
      console.error(`fetch failed: ${url} (${e.message})`);
    }
    const plainText = html ? visibleText(html).length : 0;
    if (forceRender || !html || plainText < 400) {
      const dom = await render(finalUrl);
      if (dom && visibleText(dom).length > plainText) {
        html = dom;
        rendered = true;
      }
    }
    if (!html) continue;
    const kind = kindOf(finalUrl);
    const existing = index.find((p) => p.url === url);
    const n = existing ? existing.file.split("-")[0] : String(index.length + 1).padStart(2, "0");
    const file = `${n}-${kind}.html.gz`;
    writeFileSync(join(dir, file), gzipSync(stripHtml(html), { level: 9 }));
    const entry = { url, finalUrl, file, kind, rendered };
    if (existing) Object.assign(existing, entry);
    else index.push(entry);
    console.error(`saved ${slug}/${file}${rendered ? " (rendered)" : ""}`);
  }
  writeFileSync(indexFile, `${JSON.stringify(index, null, 2)}\n`);
}

function printText(slug, max) {
  const index = JSON.parse(readFileSync(join(COMPANIES, slug, "pages.json"), "utf8"));
  for (const p of index) {
    const html = gunzipSync(readFileSync(join(COMPANIES, slug, "pages", p.file))).toString("utf8");
    console.log(`\n===== ${p.file} ${p.finalUrl}\n${visibleText(html, { forLabels: true }).slice(0, max)}`);
  }
}

/** Checks every truth.json against the shape evaluate.ts expects; prints a summary. */
function check() {
  const problems = [];
  let companies = 0, people = 0, signals = 0;
  for (const slug of readdirSync(COMPANIES).sort()) {
    const tf = join(COMPANIES, slug, "truth.json");
    if (!existsSync(tf)) {
      problems.push(`${slug}: no truth.json`);
      continue;
    }
    let t;
    try {
      t = JSON.parse(readFileSync(tf, "utf8"));
    } catch (e) {
      problems.push(`${slug}: truth.json isn't JSON (${e.message})`);
      continue;
    }
    companies++;
    for (const k of ["name", "domain", "country", "industry", "builder", "size"]) if (typeof t[k] !== "string" || !t[k]) problems.push(`${slug}: ${k} missing`);
    if (!Array.isArray(t.people)) problems.push(`${slug}: people must be a list`);
    for (const p of t.people ?? []) {
      people++;
      if (!p.name || typeof p.title !== "string") problems.push(`${slug}: person without name or title`);
      if (!SENIORITIES.includes(p.seniority)) problems.push(`${slug}: ${p.name} seniority ${p.seniority}`);
      if (!DEPARTMENTS.includes(p.department)) problems.push(`${slug}: ${p.name} department ${p.department}`);
    }
    for (const s of t.signals ?? []) {
      signals++;
      if (!s.text || !SIGNALS.includes(s.kind)) problems.push(`${slug}: signal ${JSON.stringify(s)}`);
    }
    if (!existsSync(join(COMPANIES, slug, "pages.json"))) problems.push(`${slug}: no pages.json`);
  }
  console.log(`${companies} companies, ${people} people, ${signals} signals`);
  for (const p of problems) console.log(`  ${p}`);
  process.exitCode = problems.length ? 1 : 0;
}

const args = process.argv.slice(2);
if (args[0] === "--check") check();
else if (args[0] === "--text") printText(args[1], Number(args[2] ?? 12000));
else if (args.length >= 2) await snapshot(args[0], args.slice(1).filter((a) => !a.startsWith("--")), args.includes("--render"));
else console.error("usage: snapshot.mjs <slug> <url>... [--render] | --text <slug> [max] | --check");
