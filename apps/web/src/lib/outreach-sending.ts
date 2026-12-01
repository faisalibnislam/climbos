// How a workspace's outreach sending looks to customers. If staff switch managed
// sending off (see outreach-managed.ts), "managed" reads as not set up, so the
// page only offers connecting Gmail or Outlook.

export type SendingLike = { mode: "own" | "managed" | "unavailable"; managed_available?: boolean };

export function customerSending<T extends SendingLike>(s: T, managedEnabled: boolean): T {
  if (managedEnabled) return s;
  return { ...s, mode: s.mode === "managed" ? "unavailable" : s.mode, managed_available: false };
}
