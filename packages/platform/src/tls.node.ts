// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
// A TLS handshake that reads the certificate a host serves, where Node runs (node:tls). The background window gets
// tls.ts (the shell's Rust, apps/mac/src-tauri/src/net_tls.rs) with the same answer.

import { connect } from "node:tls";
import { guardedLookup } from "./pinned-fetch.node";
import type { PeerCertificateOptions, PeerCertificateResult } from "./tls-types";

export type { PeerCertificateOptions, PeerCertificateResult } from "./tls-types";

/** The handshake only: public addresses (allowAddress), the certificate read even when it doesn't verify, nothing sent. */
export function peerCertificate(o: PeerCertificateOptions): Promise<PeerCertificateResult> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: o.host, servername: o.servername, port: o.port, rejectUnauthorized: false, lookup: guardedLookup(o.allowAddress), ALPNProtocols: ["http/1.1"] });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("TLS timed out"));
    }, o.timeoutMs);
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      const cert = socket.getPeerCertificate(false);
      const out = { cert: cert && Object.keys(cert).length ? cert : null, authorized: socket.authorized, error: socket.authorizationError ? String(socket.authorizationError) : null, protocol: socket.getProtocol() };
      socket.end();
      resolve(out);
    });
    socket.once("error", (e) => {
      clearTimeout(timer);
      socket.destroy();
      reject(e);
    });
  });
}
