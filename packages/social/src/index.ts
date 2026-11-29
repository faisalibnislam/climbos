// @climbos/social: post rules per network, validation and trimming, default
// posting times, and publishers. No runtime dependencies.
//
// Written for Climbos; no code is copied from Postiz or any other project.

export type { Network, NetworkRules, Counting } from "./rules";
export { NETWORKS, RULES, isNetwork } from "./rules";
export type { Span } from "./text";
export { countLength, findHashtags, findLinks, findMentions, graphemes, utf8Length } from "./text";
export type { Adapted, Media, MediaKind, Problem } from "./validate";
export { adaptPost, mediaKind, validatePost } from "./validate";
export type { BestTimes, BusinessType, PostingWindow, Weekday } from "./best-times";
export { bestTimes, nextBestSlot } from "./best-times";
export type { BlueskyOptions, Facet, FetchLike, FetchResponse, PostInput, PublishResult, Publisher } from "./publishers";
export {
  NotConnectedError,
  PublishError,
  blueskyFacets,
  blueskyPublisher,
  facebookPublisher,
  instagramPublisher,
  linkedinPublisher,
  notConnectedPublisher,
  publisherFor,
  threadsPublisher,
  xPublisher,
} from "./publishers";
