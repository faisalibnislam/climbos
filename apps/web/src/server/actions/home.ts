// Home, search and the parts that join everything. What a signed-in browser may ask for.
import "server-only";

export const homeDirect = ["home.get", "home.refresh", "home.hideSetup", "home.jobs", "home.search", "approvals.list"] as const;
export const homeCustom = {};
