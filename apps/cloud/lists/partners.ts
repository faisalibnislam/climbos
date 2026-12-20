// Connections to other products, social posts from Influaincer and invoices from Involets. What the web server may call.
import { internal as i } from "../convex/_generated/api";

export const partners = {
  "partners.status": ["query", i.partners.status], "partners.connect": ["action", i.partners.connect], "partners.disconnect": ["action", i.partners.disconnect], "partners.check": ["action", i.partners.check],
  "partners.listen": ["mutation", i.partners.listen], "partners.setPage": ["mutation", i.partners.setPage], "partners.refresh": ["mutation", i.partners.refresh],
  "social.accounts": ["query", i.social.accounts], "social.list": ["query", i.social.list], "social.plan": ["action", i.social.plan],
  "invoices.preview": ["action", i.invoices.preview], "invoices.make": ["action", i.invoices.make], "invoices.send": ["action", i.invoices.send], "invoices.get": ["query", i.invoices.get], "invoices.list": ["query", i.invoices.list], "invoices.totals": ["query", i.invoices.totals],
} as const;
