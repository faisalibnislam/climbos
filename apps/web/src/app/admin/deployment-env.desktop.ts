// Admin › Platform status in the desktop app: which settings this Mac has, by
// name only, from the engine (/__climbos/admin/status, Owners and Admins). The
// window has no server environment of its own.
import { cache } from "@/desktop/data/cache";
import { engineApi } from "@/desktop/data/engine";
import { CHECKED_NAMES, setDeploymentEnv } from "@/lib/platform-status";
import { PROVIDER_POWERS } from "./constants";

/** Loads the names once per navigation and hands them to lib/platform-status's evaluate(). */
export const loadDeploymentEnv = cache(async (): Promise<void> => {
  const r = await engineApi<{ set: string[] }>("/__climbos/admin/status", { names: [...new Set([...CHECKED_NAMES, ...PROVIDER_POWERS.flatMap((p) => p.env), "RESEND_API_KEY"])] });
  setDeploymentEnv(r.set);
});
