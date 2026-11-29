// Builds the customer snapshot (RFM segments, top customers, cohorts) that
// "Build segments" saves. It lives in @climbos/insights so the worker builds
// exactly the same one; kept apart from ./insights so client code doesn't
// pull the analysis package in.

export { buildSnapshot, TOP_PER_SEGMENT } from "@climbos/insights";
