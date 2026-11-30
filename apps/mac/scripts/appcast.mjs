// climbOS's Sparkle appcast (https://updates.climbos.app/appcast.xml) and where release.mjs puts things in the
// climbos-updates R2 bucket. Pure functions only (no network, no files), so they're unit tested in
// src/release.test.ts.
//
// The feed keeps the newest KEEP items, newest first. Each item is what Sparkle 2 reads: the build number
// (sparkle:version, what Sparkle compares), the version people see (sparkle:shortVersionString), pubDate, the
// minimum macOS, release notes, and an enclosure with the DMG's URL, length and EdDSA signature. Versions with
// "-beta" go to the "beta" channel, which only "Get Beta Updates" Macs see.

export const UPDATES_HOST = "https://updates.climbos.app";
export const FEED_URL = `${UPDATES_HOST}/appcast.xml`;
export const BUCKET = "climbos-updates";
export const APPCAST_KEY = "appcast.xml";
export const KEEP = 10;
export const MIN_MACOS = "26.0";
const SPARKLE_NS = "http://www.andymatuschak.org/xml-namespaces/sparkle";

/** The DMG's object key (and file name): climbOS-<version>-<build>.dmg. Never overwritten once uploaded. */
export const dmgKey = (version, build) => `climbOS-${version}-${build}.dmg`;

const escapeXml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** RFC 822 date as Sparkle's generate_appcast writes it: "Mon, 30 Nov 2026 12:00:00 +0000". */
export function rfc822(date) {
  return date.toUTCString().replace(/GMT$/, "+0000");
}

/** Release notes (plain text; "- " or "* " lines become a list) as the HTML Sparkle shows. */
export function notesHtml(text) {
  const lines = String(text ?? "")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim());
  if (!lines.length) return "<p>Bug fixes and improvements.</p>";
  const out = [];
  let list = false;
  for (const line of lines) {
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bullet && !list) out.push("<ul>");
    if (!bullet && list) out.push("</ul>");
    list = Boolean(bullet);
    out.push(bullet ? `<li>${escapeXml(bullet[1])}</li>` : `<p>${escapeXml(line.trim())}</p>`);
  }
  if (list) out.push("</ul>");
  return out.join("\n");
}

/** One <item>. `signature` is sign_update's EdDSA signature, `length` the DMG's size in bytes. */
export function renderItem({ version, build, signature, length, notes, date = new Date(), url = `${UPDATES_HOST}/${dmgKey(version, build)}` }) {
  if (!/^[1-9][0-9]*$/.test(String(build))) throw new Error(`build must be a whole number (got ${build})`);
  if (!Number.isInteger(length) || length <= 0) throw new Error(`length must be the DMG's size in bytes (got ${length})`);
  if (!signature) throw new Error("an appcast item needs the DMG's EdDSA signature (sign_update --account climbos)");
  const channel = /-beta\b/.test(version) ? "\n      <sparkle:channel>beta</sparkle:channel>" : "";
  // The notes are HTML-escaped text inside our own tags, so they can't contain "]]>" and close the CDATA early.
  return `    <item>
      <title>${escapeXml(`Version ${version}`)}</title>
      <pubDate>${rfc822(date)}</pubDate>
      <sparkle:version>${build}</sparkle:version>
      <sparkle:shortVersionString>${escapeXml(version)}</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>${MIN_MACOS}</sparkle:minimumSystemVersion>${channel}
      <description><![CDATA[
${notesHtml(notes)}
      ]]></description>
      <enclosure url="${escapeXml(url)}" length="${length}" type="application/octet-stream" sparkle:edSignature="${escapeXml(signature)}"/>
    </item>`;
}

/** The <item> blocks of an appcast, as written, with each one's build number (null if it has none). */
export function parseItems(xml) {
  return [...String(xml ?? "").matchAll(/<item\b[^>]*>[\s\S]*?<\/item>/g)].map((m) => {
    const raw = m[0];
    // Sparkle 2 writes <sparkle:version>; older feeds put sparkle:version="…" on the enclosure.
    const v = /<sparkle:version>\s*([^<\s]+)\s*<\/sparkle:version>/.exec(raw)?.[1] ?? /\bsparkle:version="([^"]+)"/.exec(raw)?.[1] ?? null;
    const build = v !== null && /^[0-9]+$/.test(v) ? Number(v) : null;
    return { raw: `    ${raw}`, build };
  });
}

/** The highest sparkle:version in a feed, or 0 when it has none. */
export function latestBuild(xml) {
  return parseItems(xml).reduce((max, i) => (i.build !== null && i.build > max ? i.build : max), 0);
}

/**
 * The build number for the next release.
 * - feed: the live appcast's text, or null when it doesn't exist yet (404)
 * - reachable: false when the feed couldn't be fetched at all (DNS not set up, offline)
 * - flag: --build N, if given
 * Returns { build, source } or throws when the flag would not be newer than what Macs already have.
 */
export function nextBuild({ feed, reachable = true, flag }) {
  const forced = flag === undefined || flag === null ? null : Number(flag);
  if (forced !== null && !(Number.isInteger(forced) && forced > 0)) throw new Error(`--build takes a whole number (got ${flag}).`);
  if (!reachable) {
    if (forced === null) throw new Error(`Couldn't read ${FEED_URL}. If this is the first release, pass --build 1.`);
    return { build: forced, source: "--build (feed unreachable)" };
  }
  if (feed === null) return forced === null ? { build: 1, source: "first release (no feed yet)" } : { build: forced, source: "--build (no feed yet)" };
  const latest = latestBuild(feed);
  if (forced === null) return { build: latest + 1, source: `feed's latest build ${latest} + 1` };
  if (forced <= latest) throw new Error(`--build ${forced} isn't newer than the feed's latest build ${latest}; Sparkle would never offer it.`);
  return { build: forced, source: `--build (feed's latest is ${latest})` };
}

/**
 * The new appcast: the new item plus the feed's existing items, newest build first, at most `keep` of them. An
 * existing item with the same build is replaced.
 */
export function writeAppcast({ existing = null, item, keep = KEEP }) {
  const fresh = parseItems(item)[0];
  if (!fresh || fresh.build === null) throw new Error("the new item has no sparkle:version");
  const items = [fresh, ...parseItems(existing).filter((i) => i.build !== null && i.build !== fresh.build)]
    .sort((a, b) => b.build - a.build)
    .slice(0, keep);
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="${SPARKLE_NS}" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>climbOS</title>
    <link>${FEED_URL}</link>
    <description>climbOS for Mac updates</description>
    <language>en</language>
${items.map((i) => i.raw).join("\n")}
  </channel>
</rss>
`;
}

/**
 * What --publish uploads, in order: the DMG first (immutable, cached for a year), then the appcast (no-cache, so
 * Macs see a new release at once). Each entry has the wrangler arguments that upload it.
 */
export function uploadPlan({ dmgPath, dmgFile, appcastPath }) {
  const objects = [
    { key: dmgFile, file: dmgPath, contentType: "application/x-apple-diskimage", cacheControl: "public, max-age=31536000, immutable" },
    { key: APPCAST_KEY, file: appcastPath, contentType: "application/xml; charset=utf-8", cacheControl: "no-cache" },
  ];
  return objects.map((o) => ({
    ...o,
    url: `${UPDATES_HOST}/${o.key}`,
    args: ["r2", "object", "put", `${BUCKET}/${o.key}`, "--file", o.file, "--content-type", o.contentType, "--cache-control", o.cacheControl, "--remote"],
  }));
}
