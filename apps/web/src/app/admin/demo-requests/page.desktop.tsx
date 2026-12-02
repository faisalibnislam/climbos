// /admin/demo-requests in the Mac app: demo requests come from climbos.app's landing page and are handled in the
// web console (docs/ux-audit.md, decision 5). Old links open Admin's Overview.
import { redirect } from "next/navigation";

export const metadata = { title: "Overview" };

export default function DemoRequestsToOverview(): never {
  redirect("/admin");
}
