// Visits to our own websites, and reports. What the web server may call.
import { internal as i } from "../convex/_generated/api";

export const traffic = {
  "traffic.sites": ["query", i.traffic.sites], "traffic.addSite": ["mutation", i.traffic.addSite], "traffic.setSite": ["mutation", i.traffic.setSite], "traffic.removeSite": ["mutation", i.traffic.removeSite], "traffic.check": ["action", i.traffic.check],
  "traffic.summary": ["query", i.traffic.summary], "traffic.days": ["query", i.traffic.days], "traffic.pages": ["query", i.traffic.pages], "traffic.sources": ["query", i.traffic.sources], "traffic.people": ["action", i.traffic.people],
  "traffic.script": ["query", i.traffic.script], "traffic.heard": ["mutation", i.traffic.heard], "traffic.identify": ["mutation", i.traffic.identify],
  "reports.overview": ["query", i.reports.overview], "reports.marketing": ["query", i.reports.marketing], "reports.sales": ["action", i.reports.sales], "reports.website": ["query", i.reports.website], "reports.export": ["action", i.reports.exportTab], "reports.setZone": ["mutation", i.reports.setZone],
} as const;
