import { ManualRunsPanel } from "@/components/manual-run/manual-runs-panel";
import { LeadsHeader } from "./header";

export default function LeadsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <LeadsHeader />
      {/* Bulk Enrich and Check buying intent runs in the background, with progress and Cancel. */}
      <ManualRunsPanel />
      {children}
    </>
  );
}
