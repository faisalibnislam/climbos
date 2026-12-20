// Visits to our own websites, and reports. What a signed-in browser may ask for.
import "server-only";

export const trafficDirect = [
  "traffic.sites", "traffic.addSite", "traffic.setSite", "traffic.removeSite", "traffic.check", "traffic.summary", "traffic.days", "traffic.pages", "traffic.sources", "traffic.people",
  "reports.overview", "reports.marketing", "reports.sales", "reports.website", "reports.export", "reports.setZone",
] as const;
export const trafficCustom = {};
