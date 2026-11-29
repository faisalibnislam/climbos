// Per-network post rules. Numbers are the platforms' published API limits,
// checked 2026-11-29 against each network's developer docs (URLs beside each
// network below); where a network allows more through its app than its API,
// the API limit is used, because that is what climbOS posts through.
// Recommendations (hashtag counts) are marked as such and only produce
// warnings. A limit left out means the network documents none.

export const NETWORKS = ["linkedin", "x", "facebook", "instagram", "threads", "bluesky"] as const;
export type Network = (typeof NETWORKS)[number];

export function isNetwork(value: string): value is Network {
  return (NETWORKS as readonly string[]).includes(value);
}

/** How a network counts the length of a post. */
export type Counting =
  /** UTF-16 code units, as most APIs check. */
  | "chars"
  /** User-perceived characters (an emoji with a skin tone is one). */
  | "graphemes"
  /** X's weighted count: links count 23, most non-Latin characters and emoji count 2. */
  | "x-weighted";

/** What one image or video may be. Sizes in bytes, lengths in seconds, aspect as width / height. */
export interface MediaLimits {
  /** MIME types the network takes. */
  formats: string[];
  minBytes?: number;
  maxBytes?: number;
  minSeconds?: number;
  maxSeconds?: number;
  minAspect?: number;
  maxAspect?: number;
  /** Animated GIFs may be bigger than other images on some networks. */
  maxGifBytes?: number;
}

export interface NetworkRules {
  network: Network;
  label: string;
  maxLength: number;
  counting: Counting;
  /** Most images in one post. */
  maxImages: number;
  /** Most videos in one post. */
  maxVideos: number;
  /** Images and videos can't be mixed in one post. */
  noMixedMedia: boolean;
  /** A post must have an image or video. */
  requiresMedia: boolean;
  /** Hard hashtag limit, if the network enforces one. */
  maxHashtags?: number;
  /** Advice, not a limit: more than this tends to look spammy. */
  recommendedHashtags: number;
  /** Hard mention limit, if the network enforces one. */
  maxMentions?: number;
  /** Hard link limit, if the network enforces one. */
  maxLinks?: number;
  /** Whether links in the text can be clicked. */
  linksClickable: boolean;
  /** Plain-English note on how links behave. */
  linkNote: string;
  /** Most images and videos together, when it is lower than the two limits added up. */
  maxItems?: number;
  /** Alt text length limit, if any. */
  maxAltText?: number;
  /** Whether alt text can be sent for videos (otherwise only images get it). */
  videoAltText: boolean;
  image: MediaLimits;
  video: MediaLimits;
}

const MB = 1_000_000;
const JPEG = "image/jpeg";
const PNG = "image/png";
const GIF = "image/gif";
const WEBP = "image/webp";
const MP4 = "video/mp4";
const MOV = "video/quicktime";

export const RULES: Record<Network, NetworkRules> = {
  linkedin: {
    network: "linkedin",
    label: "LinkedIn",
    maxLength: 3000,
    counting: "chars",
    maxImages: 20,
    maxVideos: 1,
    noMixedMedia: true,
    requiresMedia: false,
    recommendedHashtags: 3,
    linksClickable: true,
    linkNote: "The first link gets a preview card. Posts with links outside LinkedIn often reach fewer people.",
    // checked 2026-11-29 against https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api?view=li-lms-2026-11
    // (alt text 4,086, JPG/GIF/PNG, no file size limit; the pixel limit isn't checked here),
    // .../shares/multiimage-post-api (2 to 20 images) and .../shares/videos-api (MP4, 75 KB to 500 MB, 3 s to 30 min).
    maxAltText: 4086,
    videoAltText: false,
    image: { formats: [JPEG, PNG, GIF] },
    video: { formats: [MP4], minBytes: 75_000, maxBytes: 500 * MB, minSeconds: 3, maxSeconds: 30 * 60 },
  },
  x: {
    network: "x",
    label: "X",
    maxLength: 280,
    counting: "x-weighted",
    maxImages: 4,
    maxVideos: 1,
    noMixedMedia: true,
    requiresMedia: false,
    recommendedHashtags: 2,
    linksClickable: true,
    linkNote: "Every link counts as 23 characters, however long it is.",
    // checked 2026-11-29 against https://docs.x.com/x-api/media/quickstart/best-practices
    // (images 5 MB, GIFs 15 MB, Post videos 8 GB and 0.5 s to 20 min on default accounts)
    // and https://docs.x.com/x-api/media/create-media-metadata (alt text 1,000).
    maxAltText: 1000,
    videoAltText: false,
    image: { formats: [JPEG, PNG, GIF, WEBP], maxBytes: 5 * MB, maxGifBytes: 15 * MB },
    video: { formats: [MP4, MOV], maxBytes: 8_000 * MB, minSeconds: 0.5, maxSeconds: 20 * 60, minAspect: 1 / 3, maxAspect: 3 },
  },
  facebook: {
    network: "facebook",
    label: "Facebook Page",
    maxLength: 63206,
    counting: "chars",
    maxImages: 10,
    maxVideos: 1,
    noMixedMedia: true,
    requiresMedia: false,
    recommendedHashtags: 3,
    linksClickable: true,
    linkNote: "The first link gets a preview card unless the post has photos.",
    // checked 2026-11-29 against https://developers.facebook.com/docs/graph-api/reference/page/photos
    // (JPEG, BMP, PNG, GIF, TIFF up to 10 MB; alt_text_custom has no stated limit).
    // https://developers.facebook.com/docs/graph-api/reference/page/videos states no video limits.
    videoAltText: false,
    image: { formats: [JPEG, "image/bmp", PNG, GIF, "image/tiff"], maxBytes: 10 * MB },
    video: { formats: [MP4, MOV] },
  },
  instagram: {
    network: "instagram",
    label: "Instagram",
    maxLength: 2200,
    counting: "chars",
    maxImages: 20,
    maxVideos: 20,
    maxItems: 20,
    noMixedMedia: false,
    requiresMedia: true,
    maxHashtags: 30,
    recommendedHashtags: 5,
    maxMentions: 20,
    linksClickable: false,
    linkNote: "Links in captions can't be clicked. Point people to the link in your bio instead.",
    // checked 2026-11-29 against https://developers.facebook.com/docs/instagram-platform/content-publishing
    // and .../instagram-graph-api/reference/ig-user/media: JPEG only, 8 MB, 4:5 to 1.91:1; Reels MOV/MP4,
    // 300 MB, 3 s to 15 min; carousels up to 20 items; alt_text (1,000) on images only.
    maxAltText: 1000,
    videoAltText: false,
    image: { formats: [JPEG], maxBytes: 8 * MB, minAspect: 4 / 5, maxAspect: 1.91 },
    video: { formats: [MP4, MOV], maxBytes: 300 * MB, minSeconds: 3, maxSeconds: 15 * 60, minAspect: 0.01, maxAspect: 10 },
  },
  threads: {
    network: "threads",
    label: "Threads",
    maxLength: 500,
    counting: "chars",
    maxImages: 20,
    maxVideos: 20,
    maxItems: 20,
    noMixedMedia: false,
    requiresMedia: false,
    maxHashtags: 1,
    recommendedHashtags: 1,
    maxLinks: 5,
    linksClickable: true,
    linkNote: "Only one topic tag per post; the first link gets a preview card.",
    // checked 2026-11-29 against https://developers.facebook.com/docs/threads/overview and
    // https://developers.facebook.com/docs/threads/reference/publishing: JPEG/PNG 8 MB; MOV/MP4 1 GB,
    // up to 5 min; carousels 2 to 20 items; alt_text (1,000) on images and videos; 5 links.
    maxAltText: 1000,
    videoAltText: true,
    image: { formats: [JPEG, PNG], maxBytes: 8 * MB, maxAspect: 10 },
    video: { formats: [MP4, MOV], maxBytes: 1_000 * MB, maxSeconds: 5 * 60, minAspect: 0.01, maxAspect: 10 },
  },
  bluesky: {
    network: "bluesky",
    label: "Bluesky",
    maxLength: 300,
    counting: "graphemes",
    maxImages: 4,
    maxVideos: 1,
    noMixedMedia: true,
    requiresMedia: false,
    recommendedHashtags: 3,
    linksClickable: true,
    linkNote: "Links are made clickable by climbOS; the full link counts towards the 300 characters.",
    // checked 2026-11-29 against the lexicons in https://github.com/bluesky-social/atproto/tree/main/packages/api/lexicons/app/bsky
    // (embed/images.json: 4 images, image/*, 2 MB; embed/video.json: video/mp4, 300 MB; feed/post.json: 300 graphemes).
    // The lexicons set no alt text limit, so 2,000 is climbOS's own cap. The 10-minute video limit is the
    // official app's (https://github.com/bluesky-social/social-app/blob/main/src/lib/constants.ts), not a lexicon rule.
    maxAltText: 2000,
    videoAltText: true,
    image: { formats: [JPEG, PNG, GIF, WEBP], maxBytes: 2 * MB },
    video: { formats: [MP4], maxBytes: 300 * MB, maxSeconds: 10 * 60 },
  },
};
