// @climbos/social: post rules per network, validation and trimming, default
// posting times, publishers and OAuth for each network. No runtime dependencies.
//
// Written for climbOS; no code is copied from Postiz or any other project.

export type { Network, NetworkRules, Counting, MediaLimits } from "./rules";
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
  UNKNOWN_POST_ID,
  blueskyFacets,
  blueskyPublisher,
  facebookPublisher,
  instagramPublisher,
  linkedinPublisher,
  notConnectedPublisher,
  publisherFor,
  publisherFromCredentials,
  threadsPublisher,
  xPublisher,
} from "./publishers";
export type {
  BlueskyCredentials,
  BlueskySession,
  FacebookCredentials,
  InstagramCredentials,
  LinkedInCredentials,
  OAuthToken,
  PublisherDeps,
  SocialCredentials,
  ThreadsCredentials,
  XCredentials,
} from "./credentials";
export { networkForProvider, parseCredentials, providerFor } from "./credentials";
export type { ConnectedAccount, OAuthClient, OAuthNetwork, RefreshClients } from "./oauth";
export { OAUTH_NETWORKS, OAUTH_SCOPES, authorizationUrl, exchangeCode, isOAuthNetwork, refreshCredentials } from "./oauth";
export type { BlueskyClientMetadata } from "./bluesky-oauth";
export { BLUESKY_ENTRYWAY, BLUESKY_OAUTH_KID, BLUESKY_OAUTH_PATHS, BLUESKY_OAUTH_SCOPE, blueskyClientMetadata, blueskyOriginOk } from "./bluesky-oauth";
export { LINKEDIN_VERSION, linkedinCommentary } from "./linkedin";
export { BLUESKY_VIDEO_SERVICE } from "./publishers";
export { GRAPH_VERSION } from "./meta";
export type { MediaSource } from "./http";
export { MAX_DOWNLOAD_BYTES, openMedia } from "./http";
