// @climbos/leads/profile: the workspace's own business profile (v2), the
// targets every suggestion path reads from it (profileTargets), "why
// suggested", AI suggestions with sources, and the re-rank plan. Browser-safe:
// no fetching, no Node imports.

export * from "./types";
export * from "./targets";
export * from "./why";
export * from "./suggest";
export * from "./rerank";
export * from "./search-chips";
export * from "./plan";
export * from "./directory-ai";
export * from "./directory-fit";
