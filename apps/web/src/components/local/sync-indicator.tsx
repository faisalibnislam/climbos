import { ago, type SyncState, type SyncTone } from "@/lib/local-sync-label";

// The climbOS cloud relay in words, for Admin › Devices. The sync status
// itself lives in the top bar's sync center (components/local/sync-center.tsx),
// which replaced the sidebar indicator that used to be here.

/** The climbOS cloud relay's status, as the engine reports it. */
export type CloudStatus = { ok: boolean; lastOk: number | null; error: string | null };

export type SyncInfo = {
  state: SyncState;
  pending: number;
  teammates: number;
  teammatesOnline: number;
  isSender: boolean;
  /** The climbOS cloud relay, always used alongside the local network. */
  cloud?: CloudStatus;
};

export const DOT: Record<SyncTone, string> = { good: "bg-leaf", busy: "bg-fg-2", warn: "bg-amber", bad: "bg-red", quiet: "bg-fg-3" };

/** The cloud relay in words, for the sync details and Admin › Devices. */
export function describeCloud(cloud: CloudStatus | undefined, now: number): { text: string; detail: string; tone: SyncTone } {
  if (!cloud) return { text: "Not set up", detail: "This Mac isn't using the climbOS cloud.", tone: "quiet" };
  if (cloud.ok) return { text: "Connected", detail: `Last reached ${ago(now - (cloud.lastOk ?? now))}. Work reaches Macs that aren't on this network.`, tone: "good" };
  if (cloud.error) return { text: "Can't connect", detail: `${cloud.lastOk ? `Last reached ${ago(now - cloud.lastOk)}. ` : ""}Macs on this network still sync; climbOS keeps trying.`, tone: "warn" };
  return { text: "Connecting", detail: "Reaching the climbOS cloud.", tone: "busy" };
}
