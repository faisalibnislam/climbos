import { adminApi } from "./admin";
import { connectionsApi } from "./connections";
import type { Answer, Caller, DesktopApiDeps } from "./types";

// Engine endpoints for the desktop bundle's Settings and Admin pages
// (docs/stage4-conversion.md, "Engine endpoints"). main.ts's localApi asks
// here first; a null answer means "not one of ours".
//
//   admin.ts        /__climbos/admin/… (platform keys, sealing, credits, workspace AI keys and
//                   limits, sending domains, IMAP seed mailboxes, platform status) and
//                   /__climbos/account/delete
//   connections.ts  /__climbos/connections/start|status|cancel (one-click OAuth connections)

export type { Answer, Caller, DesktopApiDeps } from "./types";

export async function desktopApi(method: string, path: string, body: unknown, caller: Caller, deps: DesktopApiDeps): Promise<Answer | null> {
  if (path.startsWith("/__climbos/connections/")) return connectionsApi(method, path, body, caller, deps);
  if (path.startsWith("/__climbos/admin/") || path === "/__climbos/account/delete") return adminApi(method, path, body, caller, deps);
  return null;
}
