import { OutreachHeader } from "./header";

// Outreach: cold email from the customer's own Gmail and Outlook mailboxes.
// Campaigns, the Unibox (every reply), Mailboxes and Deliverability.
export default function OutreachLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <OutreachHeader />
      {children}
    </>
  );
}
