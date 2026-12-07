// /admin/demo-requests in the Mac app (G38, owner decision 2026-12-07): requests from climbos.app's "Request a demo"
// arrive through the team's relay; Owners and Admins approve (an invite through the sign-in service) or decline here.
import type { Metadata } from "next";
import { PageBody, PageHeader, Section } from "@/components/ui";
import { DemoRequestsPanel } from "./demo-requests-panel";

export const metadata: Metadata = { title: "Demo requests" };

export default function DemoRequestsPage() {
  return (
    <>
      <PageHeader title="Demo requests" description="People who asked for a demo on climbos.app. Approving one invites them." />
      <PageBody>
        <Section card flush>
          <DemoRequestsPanel />
        </Section>
      </PageBody>
    </>
  );
}
