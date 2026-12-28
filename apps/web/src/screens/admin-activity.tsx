"use client";
// Admin > Activity log: what was changed and by whom, newest first.
import { useState } from "react";
import { useData, type Answer } from "@/lib/call";
import { Button, Card, Notice, Pad, Row, Segmented, Waiting } from "@/ui/kit";

type Line = Answer<"admin.activity">["rows"][number];
const WHO = [{ id: "all", title: "Everything" }, { id: "staff", title: "climbOS staff" }] as const;
const PROVIDER: Record<string, string> = { gmail: "Gmail", googleAds: "Google Ads", meta: "Meta" };
const DID: Record<string, string> = { connect: "Connected", disconnect: "Disconnected", disconnectElsewhere: "Access ended elsewhere:", revokeUnconfirmed: "Couldn’t confirm the end of access to", cleared: "Cleared", switch: "Switched" };
/** The line in words, and who did it: staff stand in the line itself, others beside it. */
export function said(a: Pick<Line, "what" | "person">): { what: string; who: string | null } {
  const staff = /^(?:climbOS staff|The platform owner) \(([^)]+)\) (.*)$/s.exec(a.what), by = /^([^\s@]+@[^\s@]+) (suspended|restored|reset) (.*)$/s.exec(a.what), up = (s: string) => s.charAt(0).toUpperCase() + s.slice(1), code = /^connections\.(\w+) (\w+)\s?(.*)$/.exec(a.what);
  if (staff) return { what: up(staff[2]!), who: staff[1]! };
  if (by) return { what: `${up(by[2]!)} ${by[3]!}${a.person ? ` of ${a.person}` : ""}`, who: by[1]! };
  if (code) return { what: `${DID[code[1]!] ?? code[1]} ${PROVIDER[code[2]!] ?? code[2]}${code[3] ? `, ${code[3]}` : ""}`, who: a.person };
  return { what: a.what, who: a.person };
}
const dayName = (at: number) => new Intl.DateTimeFormat(undefined, { dateStyle: "full" }).format(at), time = (at: number) => new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(at);
function Page({ who, cursor, last, onMore, onTeam }: { who: "all" | "staff"; cursor: string | null; last: boolean; onMore: (next: string) => void; onTeam: (id: string) => void }) {
  const { data, error } = useData("admin.activity", { who, cursor });
  if (!data) return error ? <Notice text={error.message} /> : <Waiting text="Reading the log" />;
  const days = Map.groupBy(data.rows, (a) => dayName(a.at));
  return <>
    {[...days].map(([d, lines]) => <Card key={d} title={d}>{lines.map((a) => { const { what, who: by } = said(a); return <Row key={a.id} title={what} note={<>{time(a.at)}{by && `, ${by}`}{a.team && <>. <button type="button" onClick={() => onTeam(a.team!.id)} className="underline-offset-2 hover:underline">{a.team.name}</button></>}</>} />; })}</Card>)}
    {cursor === null && !data.rows.length && <p className="text-fg-2">Nothing was changed lately.</p>}
    {last && data.next && <div><Button onClick={() => onMore(data.next!)}>Show older</Button></div>}
  </>;
}
export function Activity({ onTeam }: { onTeam: (id: string) => void }) {
  const [who, setWho] = useState<"all" | "staff">("all"), [cursors, setCursors] = useState<(string | null)[]>([null]);
  return (
    <>
      <div className="w-full max-w-64"><Segmented label="Whose changes" value={who} options={[...WHO]} onChange={(w) => { setWho(w); setCursors([null]); }} /></div>
      {cursors.map((c, n) => <Page key={`${who}${c}`} who={who} cursor={c} last={n === cursors.length - 1} onMore={(next) => setCursors((all) => [...all, next])} onTeam={onTeam} />)}
    </>
  );
}
