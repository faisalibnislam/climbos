// Checking a post against a network's rules, and trimming it to fit.

import { RULES, type Network } from "./rules";
import { countLength, findHashtags, findLinks, findMentions, graphemes } from "./text";

export type MediaKind = "image" | "video";

export interface Media {
  url: string;
  kind?: MediaKind;
  altText?: string;
}

export interface Problem {
  /** Stable code for the UI and tests. */
  code:
    | "empty"
    | "too_long"
    | "needs_media"
    | "too_many_images"
    | "too_many_videos"
    | "mixed_media"
    | "too_many_hashtags"
    | "many_hashtags"
    | "too_many_mentions"
    | "too_many_links"
    | "links_not_clickable"
    | "missing_alt_text"
    | "alt_text_too_long"
    | "media_not_https";
  /** Errors stop the post; warnings are advice. */
  severity: "error" | "warning";
  /** Plain English, ready to show. */
  message: string;
}

/** The kind of a media item, from its kind or its file extension. */
export function mediaKind(m: Media): MediaKind {
  if (m.kind) return m.kind;
  return /\.(mp4|mov|m4v|webm)(\?|#|$)/i.test(m.url) ? "video" : "image";
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function validatePost(text: string, network: Network, media: Media[] = []): Problem[] {
  const r = RULES[network];
  const out: Problem[] = [];
  const err = (code: Problem["code"], message: string) => out.push({ code, severity: "error", message });
  const warn = (code: Problem["code"], message: string) => out.push({ code, severity: "warning", message });

  if (!text.trim() && media.length === 0) err("empty", `Write something to post on ${r.label}.`);

  const length = countLength(text, network);
  if (length > r.maxLength) {
    err("too_long", `${r.label} allows ${r.maxLength.toLocaleString("en")} characters; this is ${length.toLocaleString("en")}. Cut ${(length - r.maxLength).toLocaleString("en")}.`);
  }

  const images = media.filter((m) => mediaKind(m) === "image");
  const videos = media.filter((m) => mediaKind(m) === "video");
  if (r.requiresMedia && media.length === 0) err("needs_media", `${r.label} posts need at least one image or video.`);
  if (images.length > r.maxImages) err("too_many_images", `${r.label} allows up to ${plural(r.maxImages, "image")} in one post; this has ${images.length}.`);
  if (videos.length > r.maxVideos) err("too_many_videos", `${r.label} allows up to ${plural(r.maxVideos, "video")} in one post; this has ${videos.length}.`);
  if (r.noMixedMedia && images.length > 0 && videos.length > 0) err("mixed_media", `${r.label} can't mix images and videos in one post. Use one or the other.`);
  if (media.some((m) => !/^https:\/\//i.test(m.url))) err("media_not_https", "Media links must start with https://.");
  if (images.some((m) => !m.altText?.trim())) {
    warn("missing_alt_text", "Add a short description (alt text) to every image so people using screen readers know what it shows.");
  }
  if (r.maxAltText && media.some((m) => (m.altText?.length ?? 0) > r.maxAltText!)) {
    err("alt_text_too_long", `${r.label} allows image descriptions up to ${r.maxAltText.toLocaleString("en")} characters.`);
  }

  const tags = findHashtags(text).length;
  if (r.maxHashtags !== undefined && tags > r.maxHashtags) {
    err("too_many_hashtags", `${r.label} allows ${plural(r.maxHashtags, "hashtag")} per post; this has ${tags}.`);
  } else if (tags > r.recommendedHashtags) {
    warn("many_hashtags", `${plural(tags, "hashtag")} is a lot for ${r.label}; ${r.recommendedHashtags} or fewer usually works better.`);
  }

  const mentions = findMentions(text).length;
  if (r.maxMentions !== undefined && mentions > r.maxMentions) {
    err("too_many_mentions", `${r.label} allows ${plural(r.maxMentions, "mention")} per post; this has ${mentions}.`);
  }

  const links = findLinks(text).length;
  if (r.maxLinks !== undefined && links > r.maxLinks) {
    err("too_many_links", `${r.label} allows ${plural(r.maxLinks, "link")} per post; this has ${links}.`);
  }
  if (!r.linksClickable && links > 0) warn("links_not_clickable", r.linkNote);

  return out;
}

export interface Adapted {
  text: string;
  /** True if anything was removed. */
  trimmed: boolean;
}

const ELLIPSIS = "…";

/**
 * Trims `text` to fit `network`'s length limit without cutting through a
 * link, hashtag, mention, word or emoji, and ends it with "…". Text that fits
 * comes back unchanged (apart from trailing spaces).
 */
export function adaptPost(text: string, network: Network): Adapted {
  const r = RULES[network];
  const clean = text.replace(/\s+$/u, "");
  if (countLength(clean, network) <= r.maxLength) return { text: clean, trimmed: false };

  // Places we must not cut inside.
  const protectedSpans = [...findLinks(clean), ...findHashtags(clean), ...findMentions(clean)];
  const insideProtected = (i: number) => protectedSpans.some((s) => i > s.start && i < s.end);

  // Candidate cut points: grapheme boundaries, preferring word boundaries.
  const parts = graphemes(clean);
  const bounds: number[] = [];
  let pos = 0;
  for (const g of parts) {
    pos += g.length;
    bounds.push(pos);
  }

  const fits = (end: number) => countLength(clean.slice(0, end).replace(/\s+$/u, "") + ELLIPSIS, network) <= r.maxLength;

  // Binary search for the longest grapheme boundary that fits.
  let lo = 0;
  let hi = bounds.length - 1;
  let bestIndex = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (fits(bounds[mid]!)) {
      bestIndex = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  // Walk back to a word boundary outside any link, hashtag or mention.
  const atWordBoundary = (i: number) => /\s/u.test(clean[i] ?? " ") || /\s/u.test(clean[i - 1] ?? " ");
  let cut = 0;
  for (let k = bestIndex; k >= 0; k--) {
    const i = bounds[k]!;
    if (!insideProtected(i) && atWordBoundary(i)) {
      cut = i;
      break;
    }
  }
  // One very long word: cut it at the longest fitting boundary, unless that is inside a link.
  if (cut === 0) {
    for (let k = bestIndex; k >= 0; k--) {
      if (!insideProtected(bounds[k]!)) {
        cut = bounds[k]!;
        break;
      }
    }
  }

  const head = clean.slice(0, cut).replace(/[\s.,;:!?-]+$/u, "");
  return { text: head ? head + ELLIPSIS : "", trimmed: true };
}
