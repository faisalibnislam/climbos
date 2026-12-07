"use client";

import { useCallback, useState } from "react";
import { Button, Pill } from "@/components/ui";
import { useVisiblePoll } from "@/lib/visible-poll";
import { DOT, describeCloud, type SyncInfo } from "@/components/local/sync-indicator";

// Admin › Devices in the Mac app: the climbOS cloud relay's status, the
// team's Macs, which one sends scheduled work, and the cloud sending device's
// bundle (docs/Plan.md 10.8). People don't pair Macs any more: an Owner or
// Admin invites them in Settings › Team and they sign in with Google, which
// brings their Mac into the team.

type Device = { device_id: string; name: string; is_sender: boolean; added_at: string; last_seen: string | null; online: boolean; kind?: "mac" | "cloud"; sending?: boolean };
type Devices = { canManage: boolean; thisDevice: string | null; devices: Device[] };

export function DevicesPanel() {
  const [data, setData] = useState<Devices | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [cloudBundle, setCloudBundle] = useState<string | null>(null);
  // The cloud relay's status from the same engine call as the sidebar's sync indicator, and when it was read.
  const [relay, setRelay] = useState<{ cloud: SyncInfo["cloud"]; at: number } | null>(null);

  const load = useCallback(async () => {
    const [r, s] = await Promise.all([fetch("/__climbos/devices", { cache: "no-store" }), fetch("/__climbos/sync", { cache: "no-store" }).catch(() => null)]);
    if (r.ok) setData((await r.json()) as Devices);
    else setProblem("Couldn't load this team's Macs.");
    if (s?.ok) setRelay({ cloud: ((await s.json()) as SyncInfo).cloud, at: Date.now() });
  }, []);

  // Every 3 s while the window is visible.
  useVisiblePoll(load, 3000);

  const post = async (path: string, body: object, what: string) => {
    setBusy(what);
    setProblem(null);
    try {
      const r = await fetch(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
      const out = (await r.json()) as { message?: string };
      if (!r.ok) throw new Error(out.message ?? "That didn't work.");
      return out;
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(null);
      void load();
    }
  };

  if (!data) {
    return (
      <div className="h-1.5 w-48 overflow-hidden rounded-full bg-line-2" role="progressbar" aria-label="Loading this team's Macs">
        <div className="h-full w-2/5 animate-pulse rounded-full bg-pine" />
      </div>
    );
  }

  const cloud = relay ? describeCloud(relay.cloud, relay.at) : null;
  return (
    <div className="flex flex-col gap-6">
      {cloud ? (
        <div className="flex items-center gap-3 rounded-card border border-line px-4 py-3">
          <span aria-hidden className={`size-2 shrink-0 rounded-full ${DOT[cloud.tone]} ${cloud.tone === "busy" ? "animate-pulse" : ""}`} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-ui font-medium text-fg">climbOS cloud · {cloud.text}</p>
            <p className="truncate text-meta text-fg-2">{cloud.detail}</p>
          </div>
        </div>
      ) : null}
      <div className="overflow-hidden rounded-card border border-line">
        {data.devices.map((d, i) => (
          <div key={d.device_id} className={`flex items-center gap-3 px-4 py-3 ${i ? "border-t border-line" : ""}`}>
            <span aria-hidden className={`size-2 shrink-0 rounded-full ${d.online ? "bg-leaf" : "bg-fg-3"}`} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-ui font-medium text-fg">
                {d.name}
                {d.device_id === data.thisDevice ? <span className="font-normal text-fg-2"> · This Mac</span> : d.kind === "cloud" ? <span className="font-normal text-fg-2"> · Cloud device</span> : null}
              </p>
              <p className="text-meta text-fg-2">{d.kind === "cloud" ? (d.last_seen ? `Sends only while no Mac does · last seen ${new Date(d.last_seen).toLocaleString()}` : "Sends only while no Mac does · not seen yet") : d.online ? "Online on this network" : d.last_seen ? `Last seen ${new Date(d.last_seen).toLocaleString()}` : "Not seen yet"}</p>
            </div>
            {d.kind === "cloud" ? (
              d.sending ? <Pill tone="good">Sending now</Pill> : null
            ) : d.is_sender ? (
              <Pill tone="good">Sends scheduled work</Pill>
            ) : data.canManage ? (
              <Button size="sm" variant="secondary" pending={busy === d.device_id} onClick={() => void post("/__climbos/devices/sender", { deviceId: d.device_id }, d.device_id)}>
                Make sending Mac
              </Button>
            ) : null}
          </div>
        ))}
      </div>

      <div className="rounded-card border border-line p-4">
        <p className="text-section-title text-fg">Add a teammate&apos;s Mac</p>
        <p className="mt-0.5 text-meta text-fg-2">Teammates join by being invited in Settings › Team and signing in to climbOS with Google. Their Mac shows up here.</p>
      </div>
      {data.canManage && (
        <div className="rounded-card border border-line p-4">
          <p className="text-section-title text-fg">Cloud sending</p>
          <p className="mt-0.5 text-meta text-fg-2">
            A climbOS cloud device sends scheduled work (outreach, journeys, posts, ad changes) whenever the sending Mac is off, so nothing waits for a laptop. It runs on Fly.io (docs/cloud-engine.md) and needs this team bundle, stored there as the secret CLIMBOS_TEAM_JSON. Approvals stay with Owners and Admins.
          </p>
          {cloudBundle ? (
            <>
              <p className="mt-3 text-meta font-medium text-red">This contains your team key. Store it as a secret, never send it in chat or email, and leave this page when done.</p>
              <textarea readOnly value={cloudBundle} rows={4} className="mt-2 w-full rounded-control border border-line-2 bg-surface-2 p-2 font-mono text-code text-fg" onFocus={(e) => e.currentTarget.select()} />
              <Button size="sm" variant="secondary" className="mt-2" onClick={() => void navigator.clipboard.writeText(cloudBundle)}>
                Copy
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              className="mt-3"
              pending={busy === "cloud"}
              onClick={async () => {
                const out = (await post("/__climbos/devices/cloud-setup", {}, "cloud")) as { teamJson: string } | null;
                if (out) setCloudBundle(out.teamJson);
              }}
            >
              Set up cloud sending
            </Button>
          )}
        </div>
      )}
      {problem && <p className="text-meta text-red">{problem}</p>}
    </div>
  );
}
