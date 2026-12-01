"use client";

import { usePathname } from "next/navigation";
import { PageHeader } from "@/components/ui/page";
import { LeadsTabs } from "./tabs";

// A company, person, deal or opportunity page has its own header (its name, tags and
// actions, under a "Leads / Companies" breadcrumb), so the Leads header and
// tabs step aside there.
const DETAIL = /\/leads\/(companies|contacts|pipeline|opportunities)\/[0-9a-f-]{36}\/?$/i;

export function LeadsHeader() {
  const path = usePathname();
  if (DETAIL.test(path)) return null;
  return <PageHeader title="Leads" description="Find businesses that fit, learn about them from their websites, and track every deal." tabs={<LeadsTabs />} />;
}
