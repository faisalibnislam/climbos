// Grow › partners/[id] in the desktop app: the Next.js page, without link addresses. The window's address is this
// Mac's, so a tracked link built from it opens nowhere for a partner's audience (no public endpoint yet, G35).
import PartnerPage from "./page";

export { metadata } from "./page";

export default function DesktopPartnerPage(props: { params: Promise<{ slug: string; id: string }> }) {
  return <PartnerPage {...props} publicLinks={false} />;
}
