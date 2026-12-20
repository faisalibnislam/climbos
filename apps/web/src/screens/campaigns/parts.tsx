"use client";
// Small parts that more than one campaign screen shows.
import { useEffect, useState, type ReactNode } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { moment, parts, today, zoneName } from "@/lib/dates";
import { MultiCombobox } from "@/ui/combobox";
import { DateField, TimeField } from "@/ui/date";
import { Button, Notice, Popover, Radios, Sheet, Tag, Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { toast } from "@/ui/toast";
import { useApp, type TeamId } from "../app";
import { people, STATE, WHY, type Campaign, type State } from "./data";

export const StateTag = ({ state }: { state: State }) => <Tag {...STATE[state]} />;
/** The id the team knows this person by. */
export const useMyId = () => { const { team } = useApp(); return useData("teams.get", { team }).data?.people.find((p) => p.you)?.id ?? null; };
export const campaignsChanged = () => refresh("campaigns.list", "campaigns.get", "campaigns.review", "campaigns.results", "campaigns.asks");

/** As soon as it's approved, or at a time. It only answers times that can still come. */
export function WhenPick({ value, onChange }: { value: Campaign["when"]; onChange: (w: Campaign["when"]) => void }) {
  const at = value?.at ? parts(value.at) : null, [day, setDay] = useState(at?.day ?? null), [time, setTime] = useState(at?.time ?? "09:00"), [later, setLater] = useState(Boolean(value?.at)), zone = Intl.DateTimeFormat().resolvedOptions().timeZone, past = day !== null && Date.parse(moment(day, time)) <= Date.now();
  const put = (d: string | null, t: string) => { setDay(d); setTime(t); const ms = d ? Date.parse(moment(d, t)) : 0; onChange(d && ms > Date.now() ? { at: ms, zone } : null); };
  return (
    <div className="flex flex-col gap-2">
      <Radios label="When it goes" value={later ? "later" : value ? "now" : ("" as "now")} options={[{ id: "now", title: "As soon as it is approved", note: "It waits half a minute, so you can still stop it." }, { id: "later", title: "At a time", note: "It goes out by itself then, also when nobody has climbOS open." }]} onChange={(v) => { if (v === "now") { setLater(false); onChange({ at: null, zone }); } else { setLater(true); put(day, time); } }} />
      {later && <div className="flex flex-wrap items-center gap-2 pl-6.5"><DateField label="Day" value={day} min={today()} quick="future" onChange={(d) => put(d, time)} /><TimeField label="Time" value={time} step={15} onChange={(t) => put(day, t ?? "09:00")} /><span className="text-fg-2">{zoneName(zone)}</span>{past ? <p role="alert" className="w-full text-meta text-red">That time has passed. Choose a later one.</p> : !day && <p className="w-full text-meta text-fg-2">Choose the day.</p>}</div>}
    </div>
  );
}

/** A test goes to people in the team only. */
export function SendTest({ before, run, off }: { /** Saves what is still being written. */ before?: () => Promise<void>; run: (to: string[]) => Promise<{ sent: number }>; off?: boolean }) {
  const { team } = useApp(), { data: t } = useData("teams.get", { team }), [picked, setTo] = useState<string[] | null>(null), to = picked ?? (t?.people.filter((p) => p.you).map((p) => p.id as string) ?? []), { busy, error, act } = useAct();
  return (
    <Popover label="Send a test" width={320} align="end" trigger={<Button icon="paper-plane" disabled={off}>Send a test</Button>}>
      {(close) => (
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); void act(async () => { await before?.(); const r = await run(to); close(); toast({ text: `Test sent to ${people(r.sent)}.` }); }); }}>
          <p className="text-fg-2">Tests go to people in your team, 5 at most.</p>{error && <Notice text={error} />}
          <MultiCombobox label="Send the test to" value={to} options={t?.people.map((p) => ({ id: p.id, title: p.you ? `${p.name || p.email} (you)` : p.name || p.email, note: p.email }))} onChange={(l) => setTo(l.slice(0, 5))} />
          <Button type="submit" kind="primary" disabled={busy || !to.length}>{busy ? "Sending…" : "Send test"}</Button>
        </form>
      )}
    </Popover>
  );
}
export const testCampaign = (team: TeamId, id: string) => (to: string[]) => call("campaigns.test", { team, id, to: to as TeamPerson[] });
type TeamPerson = NonNullable<Parameters<typeof call<"campaigns.test">>[1]["to"]>[number];

type Out = { person: string; name: string; email: string; why: string };
/** Everyone in the segment who won't get it, and why. */
export function LeftOut({ id, onClose }: { id: string; onClose: () => void }) {
  const { team } = useApp(), [items, setItems] = useState<Out[]>([]), [next, setNext] = useState<string | null | undefined>(undefined), { error, act } = useAct(), [most, setMost] = useState(100);
  // A page may be short while there is more, so it goes on until there is something to show.
  useEffect(() => {
    let off = false;
    void act(async () => { let cursor: string | undefined, found: Out[] = []; do { const p = await call("campaigns.leftOut", { team, id, cursor }); if (off) return; found = [...found, ...p.items]; cursor = p.next ?? undefined; } while (cursor && found.length < most); setItems(found); setNext(cursor ?? null); });
    return () => { off = true; };
  }, [team, id, most, act]);
  return (
    <Sheet open title="Who is left out" width="max-w-[560px]" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      {error ? <Failed text={error} onAgain={() => setMost((m) => m + 1)} /> : next === undefined ? <Waiting text="Finding who is left out" /> : !items.length ? <p className="text-fg-2">Everyone in the segment can get it.</p> : (
        <div className="flex flex-col"><ul className="divide-y divide-line">{items.map((p) => <li key={p.person} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2"><span className="min-w-0"><a href={`/app/people/${p.person}`} className="font-medium hover:underline">{p.name || p.email || "No name"}</a>{p.email && p.name && <span className="ml-2 text-meta text-fg-2">{p.email}</span>}</span><span className="text-meta text-fg-2">{WHY[p.why] ?? p.why}</span></li>)}</ul>{next && <Button className="mt-3 self-start" onClick={() => setMost((m) => m + 300)}>Show more</Button>}</div>
      )}
    </Sheet>
  );
}
export const Label = ({ label, note, children }: { label: string; note?: ReactNode; children: ReactNode }) => <div className="flex flex-col gap-1.5"><span className="font-medium">{label}</span>{children}{note && <span className="text-meta text-fg-2">{note}</span>}</div>;
