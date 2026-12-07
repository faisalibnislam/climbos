// @climbos/outreach: the pure logic of climbOS's cold outreach engine, shared
// by the web app (editor checks, previews, the Deliverability page) and the
// worker (what is actually sent). Parts are adapted from Warmbly (Apache-2.0)
// and Sellbird (AGPL-3.0); see NOTICE and each file's header. Signed tracking
// links (node:crypto) are in "@climbos/outreach/tracking", server side only.
export * from "./time";
export * from "./rotation";
export * from "./content";
export * from "./ab";
export * from "./settings";
export * from "./checks";
export * from "./labels";
export * from "./replies";
export * from "./dsn";
export * from "./dns";
export * from "./dnsbl";
export * from "./dmarc";
export * from "./health";
export * from "./warmup";
export * from "./deliverability";
export { fnv1a32, seededRandom } from "./hash";
