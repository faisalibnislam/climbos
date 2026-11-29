"use client";

import { useEffect, useState, useTransition } from "react";
import { removePushSubscription, savePushSubscription, sendTestPush, type PushSubscriptionJson } from "@/app/notification-actions";
import { Button } from "@/components/ui";

type Status = "checking" | "unsupported" | "denied" | "off" | "on";

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration() {
  return navigator.serviceWorker.register("/sw.js", { scope: "/" });
}

/** Turns browser push on or off for this device. Only rendered when a VAPID public key is configured. */
export function PushToggle({ slug, publicKey }: { slug: string; publicKey: string }) {
  const [status, setStatus] = useState<Status>("checking");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, start] = useTransition();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let next: Status;
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) next = "unsupported";
      else if (Notification.permission === "denied") next = "denied";
      else {
        const reg = await navigator.serviceWorker.getRegistration("/");
        next = (await reg?.pushManager.getSubscription()) ? "on" : "off";
      }
      if (!cancelled) setStatus(next);
    })().catch(() => {
      if (!cancelled) setStatus("unsupported");
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const turnOn = () =>
    start(async () => {
      setMessage(null);
      try {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
          setStatus(permission === "denied" ? "denied" : "off");
          return;
        }
        const reg = await registration();
        await navigator.serviceWorker.ready;
        const sub =
          (await reg.pushManager.getSubscription()) ??
          (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
        const r = await savePushSubscription(sub.toJSON() as PushSubscriptionJson, navigator.userAgent);
        if (r.error) {
          await sub.unsubscribe().catch(() => false);
          setMessage(r.error);
          return;
        }
        setStatus("on");
      } catch {
        setMessage("This browser wouldn't turn on notifications.");
      }
    });

  const turnOff = () =>
    start(async () => {
      setMessage(null);
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await removePushSubscription(sub.endpoint);
        await sub.unsubscribe().catch(() => false);
      }
      setStatus("off");
    });

  const test = () =>
    start(async () => {
      const r = await sendTestPush(slug);
      setMessage(r.error ?? "Sent. It should appear in a few seconds.");
    });

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {status === "on" ? (
          <>
            <Button variant="secondary" size="sm" disabled={busy} onClick={turnOff}>Turn off on this device</Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={test}>Send a test</Button>
          </>
        ) : status === "off" ? (
          <Button size="sm" disabled={busy} onClick={turnOn}>Turn on browser notifications</Button>
        ) : null}
        <span className="text-xs text-fg-3">
          {status === "checking"
            ? "Checking this browser…"
            : status === "unsupported"
              ? "This browser doesn't support push notifications."
              : status === "denied"
                ? "Notifications are blocked for this site in your browser settings."
                : status === "on"
                  ? "On for this device."
                  : "Get approvals and finished work even when Climbos isn't open."}
        </span>
      </div>
      {message ? <p role="status" className="text-xs text-fg-2">{message}</p> : null}
    </div>
  );
}
