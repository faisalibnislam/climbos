import { PageHeader } from "@/components/ui/page";
import { OutreachTabs } from "./tabs";

// Outreach: cold email from the customer's own Gmail and Outlook mailboxes.
// Campaigns, the Unibox (every reply), Mailboxes and Deliverability.
export default function OutreachLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageHeader title="Outreach" description="Cold email from your own mailboxes. You approve every campaign before anything goes out." tabs={<OutreachTabs />} />
      {children}
    </>
  );
}
