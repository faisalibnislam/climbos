// Per-network post rules. Numbers are the platforms' published limits as of
// late 2026 (checked against each network's developer docs); where a network
// allows more through its app than its API, the API limit is used, because
// that is what climbOS posts through. Recommendations (hashtag counts) are
// marked as such and only produce warnings.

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
  /** Alt text length limit for images, if any. */
  maxAltText?: number;
}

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
    maxAltText: 4086,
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
    maxAltText: 1000,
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
  },
  instagram: {
    network: "instagram",
    label: "Instagram",
    maxLength: 2200,
    counting: "chars",
    maxImages: 10,
    maxVideos: 10,
    noMixedMedia: false,
    requiresMedia: true,
    maxHashtags: 30,
    recommendedHashtags: 5,
    maxMentions: 20,
    linksClickable: false,
    linkNote: "Links in captions can't be clicked. Point people to the link in your bio instead.",
  },
  threads: {
    network: "threads",
    label: "Threads",
    maxLength: 500,
    counting: "chars",
    maxImages: 10,
    maxVideos: 10,
    noMixedMedia: false,
    requiresMedia: false,
    maxHashtags: 1,
    recommendedHashtags: 1,
    maxLinks: 5,
    linksClickable: true,
    linkNote: "Only one topic tag per post; the first link gets a preview card.",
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
    maxAltText: 2000,
  },
};
