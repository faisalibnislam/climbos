import { internal as i } from "../convex/_generated/api";

export const crm = {
  "crmLink.connect": ["action", i.crmLink.connect], "crmLink.disconnect": ["action", i.crmLink.disconnect], "crmLink.status": ["query", i.crmLink.status], "crmLink.check": ["action", i.crmLink.check],
  "happenings.list": ["query", i.happenings.list], "consent.set": ["mutation", i.consent.set], "consent.get": ["query", i.consent.get],
} as const;
