// Settings › Billing in the desktop app: not used (the Mac app has no plans, checkout or invoices), so the
// tab is hidden (lib/settings-routes.ts) and an old link shows the not-found page.
import { notFound } from "next/navigation";

export default function DesktopBilling(): never {
  notFound();
}
