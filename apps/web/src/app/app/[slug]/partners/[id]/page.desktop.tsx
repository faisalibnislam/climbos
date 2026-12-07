// Grow › partners/[id] in the desktop app: the Next.js page, with link addresses on the team's relay (G35). The
// window's own address is this Mac's, so links are <relay>/l/<code>: the relay redirects and queues the click for the
// sending Mac (src-tauri/src/tasks/pages_live.rs). Without climbOS cloud the addresses stay hidden.
import PartnerPage from "./page";

export { metadata } from "./page";

export default function DesktopPartnerPage(props: { params: Promise<{ slug: string; id: string }> }) {
  return <PartnerPage {...props} publicLinks="relay" />;
}
