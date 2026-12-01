// Desktop twin of admin-actions.ts (docs/stage4-conversion.md, "Actions").
//
// Most staff actions call one admin_* database function with the person's
// own session, so the originals run in the window as they are. Saving or
// replacing a platform key needs the team's encryption key, and credits are
// changed by the engine (apps/mac/src/engine/desktop-api/admin.ts), which
// checks the person is an Owner or Admin and runs the database function as
// them. The window never holds a service-role key.
import { refresh } from "next/cache";
import { EngineError, engineApi } from "@/desktop/data/engine";
import type { FormState } from "./actions";

export const DESKTOP_AS_IS = [
  "claimFirstAdmin",
  "setUserSuspended",
  "setWorkspaceSuspended",
  "setPlan",
  "setSecretActive",
  "saveSetting",
  "saveAllSendingLimits",
  "handleDemoRequest",
  "allowSignup",
  "removeAllowedSignup",
  "setMentionCap",
  "runSourceNow",
  "sourceRuns",
] as const;

/** Posts a form's fields to an engine endpoint; its { ok } / { error } answer is the form state. */
export async function viaEngine(path: `/__climbos/${string}`, fields: Record<string, unknown>): Promise<FormState & { secret?: string }> {
  try {
    const r = await engineApi<{ ok?: string; secret?: string }>(path, fields);
    refresh();
    return { ok: r.ok, ...(r.secret ? { secret: r.secret } : {}) };
  } catch (e) {
    return { error: e instanceof EngineError ? e.message : "climbOS couldn't do that. Please try again." };
  }
}

const field = (fd: FormData, key: string) => String(fd.get(key) ?? "");

export async function addSecret(_: FormState, fd: FormData): Promise<FormState> {
  return viaEngine("/__climbos/admin/secret", { provider: field(fd, "provider"), label: field(fd, "label"), key: field(fd, "key") });
}

export async function rotateSecret(_: FormState, fd: FormData): Promise<FormState> {
  return viaEngine("/__climbos/admin/secret/rotate", { id: field(fd, "id"), provider: field(fd, "provider"), key: field(fd, "key") });
}

export async function adjustCredits(_: FormState, fd: FormData): Promise<FormState> {
  return viaEngine("/__climbos/admin/credits", { ws: field(fd, "id"), amount: field(fd, "amount"), note: field(fd, "note") });
}
