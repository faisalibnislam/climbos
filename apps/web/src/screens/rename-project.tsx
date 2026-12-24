"use client";
// Gives a project that is only a name another one. A website keeps its address.
import { MOST_NAME } from "@climbos/cloud/named";
import { useState } from "react";
import { call, refresh, useAct } from "@/lib/call";
import { Button, Field, Notice, Sheet } from "@/ui/kit";
import { useApp } from "./app";

export function RenameProject({ host, name: now, onClose }: { host: string; name: string; onClose: () => void }) {
  const { team } = useApp(), [name, setName] = useState(now), { busy, error, act } = useAct(), same = !name.trim() || name.trim() === now;
  const save = () => { if (!same) void act(async () => { await call("projects.rename", { team, host, name: name.trim() }); refresh("projects.names", "projects.list", "projects.tests", "problems.list", "runs.get"); onClose(); }); };
  return (
    <Sheet open title="Rename project" onClose={onClose} onSubmit={save} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || same}>{busy ? "Saving…" : "Save"}</Button></>}>
      <Field focus label="Name" maxLength={MOST_NAME} value={name} onChange={setName} />
      {error && <div className="pt-3"><Notice text={error} /></div>}
    </Sheet>
  );
}
