// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.

export type PeerCertificateOptions = { host: string; servername: string; port: number; timeoutMs: number; allowAddress: (ip: string) => boolean };

/** The fields of Node's PeerCertificate the callers read (issuer O/CN, subject CN, validity, subjectaltname). */
export type PeerCert = {
  issuer?: Record<string, string | string[] | undefined>;
  subject?: Record<string, string | string[] | undefined>;
  valid_from?: string;
  valid_to?: string;
  subjectaltname?: string;
};

export type PeerCertificateResult = { cert: PeerCert | null; authorized: boolean; error: string | null; protocol: string | null };
