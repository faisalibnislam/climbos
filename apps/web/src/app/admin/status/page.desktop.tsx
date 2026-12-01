// Admin › Platform status in the desktop app: the Next.js page, after asking the engine which settings this Mac has.
import PlatformStatus from "./page";
import { loadDeploymentEnv } from "../deployment-env.desktop";

export { metadata } from "./page";

export default async function DesktopPlatformStatus() {
  await loadDeploymentEnv();
  return <PlatformStatus />;
}
