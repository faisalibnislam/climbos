"use client";
// A folder's client page: one private link listing every report of the folder that has a share link.
import { useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { Confirm, Copy, Field, Notice, Pad, Row, Switch } from "@/ui/kit";
import { spends, useApp } from "./app";

export function FolderPortal({ folder, name }: { folder: string; name: string }) {
  const { team, role } = useApp(), { data } = useData("portals.of", { team, folder }), { busy, error, act } = useAct(), [asking, setAsking] = useState(false);
  const link = data ? (data.host ? `https://${data.host}/p/${data.portal}` : `${location.origin}/p/${data.portal}`) : null, can = spends(role);
  const turn = (on: boolean) => act(async () => { await call(on ? "portals.create" : "portals.revoke", { team, folder }); refresh("portals.of"); });
  return (
    <>
      <Row title="Client page" note="One link to every shared report in this folder.">
        {data === undefined ? null : <Switch label={`Client page for ${name}`} on={Boolean(data)} disabled={busy || !can} onChange={(on) => (on ? void turn(true) : setAsking(true))} />}
      </Row>
      {link && <Pad><div className="flex gap-2"><Field label="Client page link" value={link} onChange={() => {}} readOnly onFocus={(e) => e.currentTarget.select()} /><Copy text={link} label="Copy link" /></div></Pad>}
      {error && <Pad><Notice text={error} /></Pad>}
      <Confirm open={asking} title="Turn off the client page?" text="The link stops working at once. Turning it on again makes a new link." actions={[{ title: "Turn off", danger: true, onClick: () => void turn(false) }]} onClose={() => setAsking(false)} />
    </>
  );
}
