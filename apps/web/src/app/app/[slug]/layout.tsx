import { Suspense } from "react";
import { Sidebar, SidebarSkeleton } from "./sidebar";

// App shell: grey sidebar, and the page in a white panel inset into the shell.
// Below 768px the sidebar becomes a top bar with a sheet.
export default function WorkspaceLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  return (
    <div className="flex min-h-dvh min-w-0 flex-1 flex-col bg-shell md:flex-row">
      <Suspense fallback={<SidebarSkeleton />}>
        <Sidebar params={params} />
      </Suspense>
      <div className="flex min-w-0 flex-1 flex-col p-2 md:pl-0">
        <main className="flex min-h-full min-w-0 flex-1 flex-col rounded-xl border border-line bg-surface shadow-xs">{children}</main>
      </div>
    </div>
  );
}
