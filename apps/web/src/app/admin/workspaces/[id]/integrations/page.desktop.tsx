// Admin › Workspaces › Integrations in the desktop app: the Next.js page, after asking the engine which settings this Mac has.
import type { PageProps } from "@/desktop/routes";
import WorkspaceIntegrations from "./page";
import { loadDeploymentEnv } from "../../../deployment-env.desktop";

export { metadata } from "./page";

export default async function DesktopWorkspaceIntegrations(props: PageProps) {
  await loadDeploymentEnv();
  return <WorkspaceIntegrations {...(props as unknown as Parameters<typeof WorkspaceIntegrations>[0])} />;
}
