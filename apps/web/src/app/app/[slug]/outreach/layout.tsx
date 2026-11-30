import { OutreachTabs } from "./tabs";

// Outreach: cold email from the customer's own Gmail and Outlook mailboxes.
// Campaigns, the Unibox (every reply), Mailboxes and Deliverability.
export default function OutreachLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="flex min-w-0 flex-col gap-3 border-b border-line px-4 pt-6 sm:px-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl tracking-tight">Outreach</h1>
          <p className="truncate text-[13px] text-fg-2">Cold email from your own mailboxes. You approve every campaign before anything goes out.</p>
        </div>
        <OutreachTabs />
      </header>
      {children}
    </>
  );
}
