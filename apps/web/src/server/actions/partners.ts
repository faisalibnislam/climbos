// Connections to other products, social posts from Influaincer and invoices from Involets. What a signed-in browser may ask for.
import "server-only";

export const partnersDirect = [
  "partners.status", "partners.connect", "partners.disconnect", "partners.check", "partners.listen", "partners.setPage", "partners.refresh",
  "social.accounts", "social.list", "social.plan", "invoices.preview", "invoices.make", "invoices.send", "invoices.get", "invoices.list", "invoices.totals",
] as const;
export const partnersCustom = {};
