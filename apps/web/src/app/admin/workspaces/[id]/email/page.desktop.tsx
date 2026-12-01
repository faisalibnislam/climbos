// Admin › Workspaces › Sending domain in the desktop app: the Next.js page, after asking the engine which settings this Mac has.
import type { PageProps } from "@/desktop/routes";
import WorkspaceEmail from "./page";
import { loadDeploymentEnv } from "../../../deployment-env.desktop";

export { metadata } from "./page";

export default async function DesktopWorkspaceEmail(props: PageProps) {
  await loadDeploymentEnv();
  return <WorkspaceEmail {...(props as unknown as Parameters<typeof WorkspaceEmail>[0])} />;
}
