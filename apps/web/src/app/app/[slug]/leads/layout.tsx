import { Suspense } from "react";
import { LeadsTabs } from "./tabs";

export default function LeadsLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  return (
    <>
      <header className="flex flex-col gap-3 border-b border-line px-6 pt-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl tracking-tight">Leads</h1>
          <p className="text-[13px] text-fg-2">Find businesses that fit, learn about them from their own websites, and track every deal.</p>
        </div>
        <Suspense fallback={<div className="h-9" />}>
          <LeadsTabs params={params} />
        </Suspense>
      </header>
      {children}
    </>
  );
}
