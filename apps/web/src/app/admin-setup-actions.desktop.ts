// Desktop twin of admin-setup-actions.ts (docs/stage4-conversion.md, "Actions").
//
// API keys, webhooks, removing an AI key and the platform limits call one
// admin_* database function with the person's own session: the originals run
// as they are. Saving a workspace's own AI key (checked with the provider,
// then sealed), its AI limit and its sending domain (Resend, with the platform
// key) go through the engine (apps/mac/src/engine/desktop-api/admin.ts).
import { viaEngine } from "./admin-actions.desktop";
import type { SetupState } from "./admin-setup-actions";

export const DESKTOP_AS_IS = [
  "createWorkspaceApiKey",
  "revokeWorkspaceApiKey",
  "createWorkspaceWebhook",
  "setWorkspaceWebhookEnabled",
  "deleteWorkspaceWebhook",
  "sendWorkspaceTestWebhook",
  "revealWorkspaceWebhookSecret",
  "removeWorkspaceAiKey",
  "saveSendingLimits",
] as const;

const field = (fd: FormData, key: string) => String(fd.get(key) ?? "");

export async function saveWorkspaceAiKey(_: SetupState, fd: FormData): Promise<SetupState> {
  return viaEngine("/__climbos/admin/ai-key", { ws: field(fd, "ws"), provider: field(fd, "provider"), key: field(fd, "key") });
}

export async function setWorkspaceAiCap(_: SetupState, fd: FormData): Promise<SetupState> {
  return viaEngine("/__climbos/admin/ai-cap", { ws: field(fd, "ws"), cap: field(fd, "cap") });
}

export async function addWorkspaceDomain(_: SetupState, fd: FormData): Promise<SetupState> {
  return viaEngine("/__climbos/admin/domain", { ws: field(fd, "ws"), domain: field(fd, "domain"), from_local: field(fd, "from_local") });
}

export async function checkWorkspaceDomain(_: SetupState, fd: FormData): Promise<SetupState> {
  return viaEngine("/__climbos/admin/domain/check", { id: field(fd, "id") });
}

export async function removeWorkspaceDomain(_: SetupState, fd: FormData): Promise<SetupState> {
  return viaEngine("/__climbos/admin/domain/remove", { id: field(fd, "id") });
}
