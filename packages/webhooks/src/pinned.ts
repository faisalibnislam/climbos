// Sends one webhook POST over HTTPS to an address that was already checked,
// so a second DNS answer (DNS rebinding) can't send it somewhere private; the
// TLS certificate is still checked against the host name in the URL.
// Redirects are never followed, and at most maxBodyBytes of the answer is read.
// Shared in @climbos/platform: node:https pinned by its lookup in Node, the
// shell's Rust in the Mac app's background window.
export {
  pinnedHttpsTransport,
  pinnedLookup,
  PinnedAddressError,
  type PinnedPost as PinnedRequest,
  type PinnedPostResponse as PinnedResponse,
  type PostTransport as Transport,
} from "@climbos/platform/pinned-fetch";
