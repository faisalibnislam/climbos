// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
// The certificate a host serves, in the Mac app's background window: the shell does the handshake in Rust
// (backend.ts tlsPeer, src-tauri/src/net_tls.rs) and refuses private addresses itself. Node resolves this module to
// tls.node.ts.

import { netBackend } from "./backend";
import type { PeerCertificateOptions, PeerCertificateResult } from "./tls-types";

export type { PeerCertificateOptions, PeerCertificateResult } from "./tls-types";

export async function peerCertificate(o: PeerCertificateOptions): Promise<PeerCertificateResult> {
  const b = netBackend();
  if (!b.tlsPeer) throw Object.assign(new Error("This host can't open TLS connections."), { code: "ENOTSUP" });
  return b.tlsPeer(o.servername || o.host, o.port, o.timeoutMs);
}
