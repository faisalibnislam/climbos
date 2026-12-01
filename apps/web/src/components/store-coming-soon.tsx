import { ComingSoon } from "@/components/ui";

/** The one message shown on Money (and Insights, whose customer groups need a store) while no store can be connected. Forecast doesn't repeat it. */
export const STORE_COMING_SOON_TITLE = "Store connections are coming soon";
export const STORE_COMING_SOON_BODY =
  "Soon you'll connect your online store or payments in one click, and climbOS will show sales, margins, forecasts and customer groups here. Nothing to set up now.";

export function StoreComingSoon({ className = "" }: { className?: string }) {
  return <ComingSoon title={STORE_COMING_SOON_TITLE} body={STORE_COMING_SOON_BODY} className={className} />;
}
