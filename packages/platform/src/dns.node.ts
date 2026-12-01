// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
// node:dns itself, where Node runs. The background window gets dns.ts.
export { lookup, resolve4, resolve6, resolveCname, resolveMx, resolveTxt, Resolver } from "node:dns/promises";
export { promises } from "node:dns";
export type { LookupAddress, MxRecord } from "node:dns";
