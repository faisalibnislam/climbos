// Desktop twin of admin/outreach-engine/actions.ts (docs/stage4-conversion.md, "Actions").
// The warm-up switch, seed settings and blocklists call one admin_* function with the person's session:
// the originals run as they are. An IMAP seed's app password is sealed and saved by the engine
// (/__climbos/admin/seed-mailbox, Owners and Admins only).
import { viaEngine } from "@/app/admin-actions.desktop";
import type { FormState } from "@/app/actions";

export const DESKTOP_AS_IS = ["setWarmupSwitch", "updateSeed", "removeSeed", "saveBlocklists"] as const;

const PURPOSES = ["warmup", "placement", "dmarc"] as const;

export async function addImapSeed(_: FormState, fd: FormData): Promise<FormState> {
  return viaEngine("/__climbos/admin/seed-mailbox", {
    address: String(fd.get("address") ?? ""),
    password: String(fd.get("password") ?? ""),
    purposes: PURPOSES.filter((p) => fd.get(`purpose_${p}`) === "on"),
  });
}
