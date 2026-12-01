// Admin › Outreach engine in the desktop app: the Next.js page, after asking the engine which mail clients this
// Mac has (so the Gmail and Outlook seed links show); those links run through the engine's sign-in.
import { loadConnectionEnv } from "@/lib/connect-account";
import OutreachEnginePage from "./page";

export { metadata } from "./page";

export default async function DesktopOutreachEnginePage() {
  await loadConnectionEnv();
  return <OutreachEnginePage />;
}
