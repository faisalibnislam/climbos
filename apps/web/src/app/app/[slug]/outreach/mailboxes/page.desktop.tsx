// Outreach › Mailboxes in the desktop app: the Next.js page's content, with
// the one-click Gmail and Outlook options from the engine (the window can't
// read the OAuth settings; see apps/mac/src/engine/desktop-api/outreach.ts).
import type { Metadata } from "next";
import { Suspense } from "react";
import { engineApi } from "@/desktop/data/engine";
import { PageSkeleton } from "../../page-header";
import { MailboxesContent, type MailboxOptions } from "./mailboxes-content";

// Not re-exported from ./page: that file loads the server's OAuth helpers (Node only).
export const metadata: Metadata = { title: "Mailboxes · Outreach" };

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ mailbox?: string; open?: string }> };

const NONE: MailboxOptions = { gmail: false, outlook: false };

export default function Mailboxes(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton header={false} label="Loading your mailboxes" />}>
      <Content {...props} />
    </Suspense>
  );
}

async function Content(props: Props) {
  // Without the engine's answer the page still loads, without the Connect buttons (as a server without OAuth settings).
  const options = await engineApi<MailboxOptions>("/__climbos/outreach/mailbox-options").catch(() => NONE);
  return <MailboxesContent {...props} options={{ gmail: options.gmail === true, outlook: options.outlook === true }} />;
}
