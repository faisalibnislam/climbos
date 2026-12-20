"use client";
// Everything climbOS is connected to: the customer list and the team's other products.
import { useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { when } from "@/lib/format";
import { ConnectionCard } from "@/ui/connection";
import { Button, Field, Notice, Sheet, Waiting } from "@/ui/kit";
import { toast } from "@/ui/toast";
import { manages, useApp } from "../app";
import { crmChanged } from "../crm/data";
import { Partners } from "../partners/connect";

export function CustomerList() {
  const { team, role } = useApp(), { data: l } = useData("crmLink.status", { team }), [asks, setAsks] = useState(false), [url, setUrl] = useState(""), [key, setKey] = useState(""), { busy, error, act } = useAct(), changed = () => { refresh("crmLink.status", "crm.fields"); crmChanged(); };
  if (l === undefined) return <Waiting text="Checking your connections" />;
  return (
    <>
      <ConnectionCard link={{ id: "crm", name: "Customer list", icon: "users", does: "Where people, companies, deals and tasks are kept.", things: "changes", state: !l ? "off" : l.problem ? "trouble" : "on", account: l ? new URL(l.url).host : undefined, last: l ? (l.checkedAt ? `checked ${when(l.checkedAt)}` : `connected ${when(l.since)}`) : undefined, trouble: l?.problem ?? undefined }} canChange={manages(role)} onConnect={() => { setUrl(l?.url ?? ""); setAsks(true); }} onDisconnect={() => void act(async () => { await call("crmLink.disconnect", { team }); changed(); toast({ text: "The customer list is disconnected. Nothing in it was deleted." }); })} />
      {error && !asks && <Notice text={error} />}
      <Sheet open={asks} title="Connect your customer list" onClose={() => setAsks(false)} onSubmit={() => void act(async () => { const r = await call("crmLink.connect", { team, url: url.trim(), key: key.trim() }); setKey(""); changed(); setAsks(false); toast({ text: r.live ? `${r.name} is connected.` : `${r.name} is connected. Changes made there show up when you open a page.` }); })} footer={<><Button disabled={busy} onClick={() => setAsks(false)}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || !url.trim() || key.trim().length < 20}>{busy ? "Connecting…" : "Connect"}</Button></>}>
        <div className="flex flex-col gap-4">{error && <Notice text={error} />}<p className="text-fg-2">climbOS keeps your customers in your own Twenty. In Twenty, open Settings, then APIs & Webhooks, and make a key for climbOS.</p><label className="flex flex-col gap-1.5"><span className="font-medium">Address</span><Field label="Address" placeholder="https://" value={url} onChange={setUrl} /></label><label className="flex flex-col gap-1.5"><span className="font-medium">API key</span><Field label="API key" type="password" autoComplete="off" value={key} onChange={setKey} /></label>{busy && <Waiting now text="Connecting and preparing the fields climbOS needs" />}</div>
      </Sheet>
    </>
  );
}
export const ConnectionsTop = () => <div className="flex flex-col gap-3"><CustomerList /><Partners /></div>;
