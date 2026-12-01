#!/usr/bin/env node
// Prepares the local AI models for updates.climbos.app (docs/mac-architecture-plan.md 2b) and prints the upload
// commands. It never uploads: the owner runs the printed commands.
//
//   node apps/mac/scripts/models-upload.mjs <folder>
//
// <folder> holds models/<name>/<sha256>/<file>, the same layout as the bucket (climbos-updates, served at
// https://updates.climbos.app/models/...). Every file is checked against the manifest
// (packages/leads/src/models/manifest.ts) for size and SHA-256 first. Files under 300 MB go up with
// `wrangler r2 object put` (its limit); larger ones with the AWS CLI's multipart upload to R2's S3 endpoint
// (set R2_ACCOUNT_ID and an R2 API token's AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY first).

import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MANIFEST = resolve(HERE, "../../../packages/leads/src/models/manifest.ts");
const BUCKET = "climbos-updates";
const WRANGLER_LIMIT = 300 * 1024 * 1024;

/** name, path, sha256, size for every file in the manifest. */
export function manifestFiles(source = readFileSync(MANIFEST, "utf8")) {
  const out = [];
  for (const block of source.split(/\n  \{\n    name: /).slice(1)) {
    const name = /^"([^"]+)"/.exec(block)?.[1];
    for (const m of block.matchAll(/\{ path: "([^"]+)", sha256: "([0-9a-f]{64})", size: ([\d_]+) \}/g)) out.push({ name, path: m[1], sha256: m[2], size: Number(m[3].replaceAll("_", "")) });
  }
  return out;
}

const sha256 = (file) =>
  new Promise((ok, fail) => {
    const h = createHash("sha256");
    createReadStream(file).on("data", (d) => h.update(d)).on("end", () => ok(h.digest("hex"))).on("error", fail);
  });

async function main() {
  const folder = process.argv[2];
  if (!folder) throw new Error("usage: models-upload.mjs <folder with models/<name>/<sha256>/<file>>");
  const files = manifestFiles();
  const commands = [];
  for (const f of files) {
    const key = `models/${f.name}/${f.sha256}/${f.path}`;
    const local = join(resolve(folder), key);
    if (!existsSync(local)) throw new Error(`Missing ${local}`);
    if (statSync(local).size !== f.size) throw new Error(`${local}: ${statSync(local).size} bytes, the manifest says ${f.size}`);
    const got = await sha256(local);
    if (got !== f.sha256) throw new Error(`${local}: SHA-256 ${got}, the manifest says ${f.sha256}`);
    const type = f.path.endsWith(".json") ? "application/json" : "application/octet-stream";
    const cache = "public, max-age=31536000, immutable";
    commands.push(
      f.size < WRANGLER_LIMIT
        ? `npx --yes wrangler@4 r2 object put ${BUCKET}/${key} --file ${JSON.stringify(local)} --content-type ${type} --cache-control "${cache}" --remote`
        : `aws s3 cp ${JSON.stringify(local)} s3://${BUCKET}/${key} --endpoint-url "https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com" --content-type ${type} --cache-control "${cache}"`,
    );
    console.error(`ok  ${key}  ${(f.size / 1e6).toFixed(1)} MB`);
  }
  console.log(["# Checked against the manifest. Not run: the owner uploads.", ...commands, "# Then check each is served whole:", ...files.map((f) => `curl -sI https://updates.climbos.app/models/${f.name}/${f.sha256}/${f.path} | grep -i content-length  # ${f.size}`)].join("\n"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
