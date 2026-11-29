// Images and videos on a content item, shared by the editor (browser) and
// the save action (server). An item is either an https:// link or a file in
// the private content-media bucket, stored as "storage:ws/<workspace>/<file>"
// in media_urls, with its alt text in media_alt and what is known about the
// file in media_meta (same positions). See the social_media migration.

import { RULES, type Media, type MediaKind, type Network } from "@climbos/social";

export const MEDIA_BUCKET = "content-media";
export const MAX_MEDIA = 10;
/** The database's cap on one description; each network's own (lower) limit is checked per channel. */
export const MAX_ALT_CHARS = 5000;
/** What the bucket accepts (matches the migration). */
export const UPLOAD_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp", "video/mp4", "video/quicktime"] as const;
export const MAX_UPLOAD_BYTES = 1_000_000_000;

export type MediaItem = {
  /** An https:// link or "storage:ws/<workspace>/<file>". */
  ref: string;
  alt: string;
  kind: MediaKind;
  mime?: string;
  bytes?: number;
  durationSeconds?: number;
  width?: number;
  height?: number;
};

/** What is stored in media_meta for one item. */
export type MediaMeta = { kind?: MediaKind; mime?: string; bytes?: number; duration_seconds?: number; width?: number; height?: number };

const STORAGE = "storage:";
export const isStorageRef = (ref: string) => ref.startsWith(STORAGE);
export const storagePath = (ref: string) => ref.slice(STORAGE.length);
export const storageRef = (path: string) => `${STORAGE}${path}`;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const PATH = new RegExp(`^ws/(${UUID})/[A-Za-z0-9][A-Za-z0-9._-]{0,199}$`, "i");

/** The workspace a storage path belongs to, or null (matches content_media_workspace in SQL). */
export function pathWorkspace(path: string): string | null {
  return PATH.exec(path)?.[1]?.toLowerCase() ?? null;
}

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
};

/** Where a new upload goes: a random name in the workspace's folder. */
export function uploadPath(workspaceId: string, mime: string, id: string): string {
  return `ws/${workspaceId.toLowerCase()}/${id}.${EXT[mime] ?? "bin"}`;
}

export function kindOf(mime: string | undefined, ref: string): MediaKind {
  if (mime) return mime.startsWith("video/") ? "video" : "image";
  return /\.(mp4|mov|m4v|webm)(\?|#|$)/i.test(ref) ? "video" : "image";
}

const num = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= max ? v : undefined);

/** The items as the database rows hold them. */
export function fromRow(urls: string[], alts: string[], meta: unknown): MediaItem[] {
  const metas = Array.isArray(meta) ? (meta as MediaMeta[]) : [];
  return urls.map((ref, i) => {
    const m = metas[i] ?? {};
    const mime = typeof m.mime === "string" ? m.mime : undefined;
    return {
      ref,
      alt: alts[i] ?? "",
      kind: m.kind === "video" || m.kind === "image" ? m.kind : kindOf(mime, ref),
      mime,
      bytes: num(m.bytes, 1e13),
      durationSeconds: num(m.duration_seconds, 1e6),
      width: num(m.width, 1e5),
      height: num(m.height, 1e5),
    };
  });
}

/** The three columns for a list of items. Trailing empty alt texts and details are left off. */
export function toRow(items: MediaItem[]): { media_urls: string[]; media_alt: string[]; media_meta: MediaMeta[] } {
  const media_alt = items.map((i) => i.alt);
  while (media_alt.length && !media_alt[media_alt.length - 1]) media_alt.pop();
  return {
    media_urls: items.map((i) => i.ref),
    media_alt,
    media_meta: items.map((i) => ({
      kind: i.kind,
      ...(i.mime ? { mime: i.mime } : {}),
      ...(i.bytes ? { bytes: i.bytes } : {}),
      ...(i.durationSeconds ? { duration_seconds: Math.round(i.durationSeconds * 10) / 10 } : {}),
      ...(i.width ? { width: Math.round(i.width) } : {}),
      ...(i.height ? { height: Math.round(i.height) } : {}),
    })),
  };
}

/**
 * Reads the editor's media list (JSON) and checks it. Storage files must be in
 * `workspaceId`'s folder; links must be https://. Size and type are filled in
 * from Storage by the caller, so the browser's word isn't trusted for those.
 */
export function parseMedia(raw: string, workspaceId: string): MediaItem[] | { error: string } {
  let list: unknown;
  try {
    list = raw.trim() ? JSON.parse(raw) : [];
  } catch {
    return { error: "We couldn't read the media list. Reload the page and try again." };
  }
  if (!Array.isArray(list)) return { error: "We couldn't read the media list. Reload the page and try again." };
  if (list.length > MAX_MEDIA) return { error: `Add at most ${MAX_MEDIA} images or videos.` };
  const out: MediaItem[] = [];
  for (const v of list as Record<string, unknown>[]) {
    const ref = typeof v?.ref === "string" ? v.ref.trim() : "";
    if (isStorageRef(ref)) {
      if (pathWorkspace(storagePath(ref)) !== workspaceId.toLowerCase()) return { error: "Media files must be uploaded to this workspace." };
    } else if (!/^https:\/\/\S+$/i.test(ref) || ref.length > 2000) {
      return { error: "Media links must start with https://." };
    }
    const alt = typeof v.alt === "string" ? v.alt.trim() : "";
    if (alt.length > MAX_ALT_CHARS) return { error: `Keep each description under ${MAX_ALT_CHARS.toLocaleString("en")} characters.` };
    const mime = typeof v.mime === "string" && /^(image|video)\/[a-z0-9.+-]{1,50}$/i.test(v.mime) ? v.mime.toLowerCase() : undefined;
    out.push({
      ref,
      alt,
      kind: v.kind === "video" || v.kind === "image" ? v.kind : kindOf(mime, ref),
      mime,
      bytes: num(v.bytes, 1e13),
      durationSeconds: num(v.durationSeconds, 1e6),
      width: num(v.width, 1e5),
      height: num(v.height, 1e5),
    });
  }
  return out;
}

/**
 * The items as @climbos/social media, for checks and previews. Storage files
 * get `urls[ref]` (a signed link) when given, or a stand-in https link that
 * is only for checking.
 */
export function toSocialMedia(items: MediaItem[], urls: Record<string, string> = {}): Media[] {
  return items.map((i) => ({
    url: urls[i.ref] ?? (isStorageRef(i.ref) ? `https://storage.climbos.invalid/${storagePath(i.ref)}` : i.ref),
    kind: i.kind,
    ...(i.alt ? { altText: i.alt } : {}),
    ...(i.mime ? { mime: i.mime } : {}),
    ...(i.bytes ? { bytes: i.bytes } : {}),
    ...(i.durationSeconds ? { durationSeconds: i.durationSeconds } : {}),
    ...(i.width ? { width: i.width } : {}),
    ...(i.height ? { height: i.height } : {}),
  }));
}

/** The tightest alt text limit across the channels that send alt text for this kind, for the editor's counter. */
export function altLimit(channels: Network[], kind: MediaKind): { limit: number; network: Network } | null {
  let best: { limit: number; network: Network } | null = null;
  for (const c of channels) {
    const r = RULES[c];
    if (kind === "video" && !r.videoAltText) continue;
    if (r.maxAltText !== undefined && (!best || r.maxAltText < best.limit)) best = { limit: r.maxAltText, network: c };
  }
  return best;
}

/** Channels that don't send this item's alt text (videos on most networks). */
export function altNotSent(channels: Network[], kind: MediaKind): Network[] {
  return kind === "video" ? channels.filter((c) => !RULES[c].videoAltText) : [];
}
