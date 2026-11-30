import { Suspense, type ReactNode } from "react";
import { SidebarData, SidebarDataSkeleton } from "../../[slug]/sidebar";

/**
 * The workspace's parts of the sidebar (switcher, bell, account menu,
 * palette). A layout, so it renders once per workspace, not on every page.
 * Its own boundary means a workspace switch shows placeholders here while
 * the nav and the rest of the frame stay as they are.
 */
export default function SidebarSlot({ params, children }: { params: Promise<{ slug: string }>; children: ReactNode }) {
  return (
    <>
      <Suspense fallback={<SidebarDataSkeleton />}>
        <Data params={params} />
      </Suspense>
      {children}
    </>
  );
}

async function Data({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <SidebarData slug={slug} />;
}
