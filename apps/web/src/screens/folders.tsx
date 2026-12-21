"use client";
// One folder for each client or project, and who gets its reports by email.
import Link from "next/link";
import { useState } from "react";
import { letter } from "@climbos/engine";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day, plural } from "@/lib/format";
import { Button, Card, Confirm, Empty, Field, Grade, IconButton, Menu, Notice, Pad, PageHeader, Row, Scroll, Sheet, Switch, Tag, textLink, Waiting } from "@/ui/kit";
import { FolderPortal } from "./folder-portal";
import { useApp } from "./app";

type Folder = Answer<"folders.list">[number];

function Name({ folder, onClose }: { folder?: Folder; onClose: () => void }) {
  const { team } = useApp(), [name, setName] = useState(folder?.name ?? ""), { busy, error, act } = useAct();
  return (
    <Sheet open title={folder ? "Rename folder" : "New folder"} onClose={onClose} onSubmit={() => void act(async () => { await call("folders.save", { team, id: folder?.id, name }); refresh("folders.list"); onClose(); })} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !name.trim()}>{folder ? "Rename" : "Create folder"}</Button></>}>
      <div className="flex flex-col gap-3"><Field focus label="Name" placeholder="Client or project" maxLength={80} value={name} onChange={setName} />{error && <Notice text={error} />}</div>
    </Sheet>
  );
}

function One({ f }: { f: Folder }) {
  const { team, me } = useApp(), { data: runs } = useData("runs.list", { team, limit: 200 }), { data: t } = useData("teams.get", { team }), { busy, error, act } = useAct(), [email, setEmail] = useState(""), [sheet, setSheet] = useState<"name" | "delete" | null>(null);
  const tests = (runs ?? []).filter((r) => r.folder === f.id), save = (part: { send?: boolean; clients?: string[] }) => act(async () => { await call("folders.save", { team, id: f.id, ...part }); refresh("folders.list"); }), emails = f.clients.map((c) => c.email);
  return (
    <Card title={f.name} action={<Menu trigger={<IconButton name="ellipsis" title={`More for ${f.name}`} />} items={[{ title: "Rename…", onClick: () => setSheet("name") }, { title: "Delete folder…", danger: true, onClick: () => setSheet("delete") }]} />}
      note={f.clients.length > 0 && <>Emails come from {t?.branding?.on && t.branding.company ? t.branding.company : (t?.name ?? "your team")}, and replies go to {f.replyTo || me.email}. Each has a link to stop them. <Link href="/app/settings/branding" className={textLink}>Branding</Link></>}>
      {tests.slice(0, 5).map((r) => <Row key={r.uuid} title={<Link href={r.pair ? `/app/compare/${r.pair}` : `/app/tests/${r.uuid}`} className="hover:underline">{r.host}</Link>} note={day(r.date)}>{r.score !== null && r.status === "finished" && <Grade letter={letter(r.score)} size={26} />}</Row>)}
      <Row title={<span className="text-fg-2">{tests.length ? plural(tests.length, "test") : "No tests yet. Choose this folder when you start one, or move a report here."}</span>} />
      <FolderPortal folder={f.id} name={f.name} />
      <Row title="Email the report of every scheduled test" note="You can also send a single report from its menu."><Switch label={`Email scheduled reports for ${f.name}`} on={f.send} disabled={busy} onChange={(send) => void save({ send })} /></Row>
      {f.clients.map((c) => <Row key={c.email} title={<span className="flex items-center gap-2">{c.email}{c.stopped && <Tag text="Stopped the emails" tone="amber" />}</span>}><IconButton name="xmark" title={`Remove ${c.email}`} disabled={busy} onClick={() => void save({ clients: emails.filter((e) => e !== c.email) })} /></Row>)}
      {f.clients.length < 5 && <Pad><form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (email.trim()) void save({ clients: [...emails, email] }).then((ok) => { if (ok) setEmail(""); }); }}><Field label="Email address" type="email" placeholder="client@example.com" value={email} onChange={setEmail} /><Button type="submit" disabled={busy || !email.trim()}>Add</Button></form></Pad>}
      {error && <Pad><Notice text={error} /></Pad>}
      {sheet === "name" && <Name folder={f} onClose={() => setSheet(null)} />}
      <Confirm open={sheet === "delete"} title={`Delete ${f.name}?`} text="Its reports and schedules stay in the team. Nobody gets emails from it any more." actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { await call("folders.remove", { team, id: f.id }); refresh("folders.list", "runs.list", "schedules.list"); }) }]} onClose={() => setSheet(null)} />
    </Card>
  );
}

export function Folders() {
  const { team } = useApp(), { data, error } = useData("folders.list", { team }), [makes, setMakes] = useState(false);
  return (
    <>
      <PageHeader title="Folders" subtitle="One for each client or project, with reports sent by email"><Button kind="primary" icon="plus" onClick={() => setMakes(true)}>New folder</Button></PageHeader>
      <Scroll center={!error && data?.length === 0}>{error ? <Notice text={error.message} /> : !data ? <Waiting text="Loading folders" /> : !data.length ? <Empty icon="folder" title="No folders yet" text="Keep each client’s tests together, and email them reports with your own branding."><Button kind="primary" onClick={() => setMakes(true)}>New folder</Button></Empty> : <div className="flex flex-col gap-6">{data.map((f) => <One key={f.id} f={f} />)}</div>}</Scroll>
      {makes && <Name onClose={() => setMakes(false)} />}
    </>
  );
}
