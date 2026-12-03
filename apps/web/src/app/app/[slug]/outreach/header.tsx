"use client";

import { usePathname } from "next/navigation";
import { PageHeader } from "@/components/ui/page";
import { OutreachTabs } from "./tabs";

// A campaign has its own header (its name as the page title, its status and actions, under an
// "Outreach / Campaigns" breadcrumb), so the Outreach header and tabs step aside there, as Leads does
// on a company's page (December audit #38).
export const CAMPAIGN_PAGE = /\/outreach\/campaigns\/[^/]+(?:\/[^/]+)?\/?$/;

export function OutreachHeader() {
  const path = usePathname();
  if (CAMPAIGN_PAGE.test(path)) return null;
  return <PageHeader title="Outreach" description="Cold email from your own mailboxes. You approve every campaign before anything goes out." tabs={<OutreachTabs />} />;
}
