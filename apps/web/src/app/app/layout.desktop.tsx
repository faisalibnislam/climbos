// The workspace shell in the desktop app: the same layout as the Next.js
// build (./layout.tsx), with the @sidebar slot filled here (Next fills it from
// the parallel route). Switching workspace re-renders only the slot.
import { Suspense, type ReactNode } from "react";
import { useParams } from "next/navigation";
import AppShellLayout from "./layout";
import { SidebarData, SidebarDataSkeleton } from "./[slug]/sidebar";

export default function DesktopAppShell({ children }: { children: ReactNode }) {
  const { slug } = useParams<{ slug?: string }>();
  const sidebar = typeof slug === "string" ? (
    <Suspense fallback={<SidebarDataSkeleton />}>
      <SidebarData slug={slug} />
    </Suspense>
  ) : null;
  return <AppShellLayout sidebar={sidebar}>{children}</AppShellLayout>;
}
