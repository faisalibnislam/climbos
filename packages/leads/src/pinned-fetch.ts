// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// A fetch whose connections can only reach addresses that passed the SSRF
// check (assertPublicUrl refuses private literals first). The implementation
// is shared with packages/seo and packages/webhooks in @climbos/platform:
// undici with a checking DNS lookup in Node, the shell's Rust in the Mac
// app's background window.
export { BlockedAddressError, guardedLookup, pinnedFetch } from "@climbos/platform/pinned-fetch";
