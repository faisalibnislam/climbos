import type { Metadata } from "next";
import { Suspense } from "react";
import { mailboxOptions } from "@/lib/outreach-mailbox";
import { PageSkeleton } from "../../page-header";
import { MailboxesContent } from "./mailboxes-content";

export const metadata: Metadata = { title: "Mailboxes · Outreach" };

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ mailbox?: string; open?: string }> };

export default function Mailboxes(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton header={false} label="Loading your mailboxes" />}>
      <MailboxesContent {...props} options={mailboxOptions()} />
    </Suspense>
  );
}
