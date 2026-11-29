import { Suspense } from "react";
import { LeadsTabs } from "./tabs";

export default function LeadsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="flex min-w-0 flex-col gap-3 border-b border-line px-4 pt-6 sm:px-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl tracking-tight">Leads</h1>
          <p className="text-[13px] text-fg-2">Find businesses that fit, learn about them from their own websites, and track every deal.</p>
        </div>
        <Suspense fallback={<div className="h-9" />}>
          <LeadsTabs />
        </Suspense>
      </header>
      {children}
    </>
  );
}
