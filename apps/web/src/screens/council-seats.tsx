"use client";
// New review of the Design council, step 2: who sits. The five who fit are there already; each can be swapped or taken out, and the others wait below.
import { LEAST_MEMBERS, MEMBERS, memberOf, MOST_MEMBERS, type MemberId } from "@climbos/engine/council-parts";
import { useRef } from "react";
import { lower, plural } from "@/lib/format";
import { Button, Card, cx, IconButton, Menu } from "@/ui/kit";
import { MemberFace, useProfile } from "./council-cast";

const NUMBERS: Record<number, string> = { 3: "Three", 10: "Ten" };
export function CouncilSeats({ members, usual, compares, onChange }: { members: MemberId[]; /** The five who are suggested. */ usual: MemberId[]; /** There are rivals, which one of them compares with. */ compares: boolean; /** Null goes back to those who are suggested. */ onChange: (m: MemberId[] | null) => void }) {
  const profile = useProfile(), box = useRef<HTMLDivElement>(null), away = MEMBERS.filter((m) => !members.includes(m.id)), least = members.length <= LEAST_MEMBERS, most = members.length >= MOST_MEMBERS, same = members.length === usual.length && usual.every((m) => members.includes(m));
  /** What was pressed is gone after it, so the keyboard goes on with the same button of the next one, or the last. */
  const after = (what: string, at: number) => requestAnimationFrame(() => { const all = box.current?.querySelectorAll<HTMLElement>(`[data-${what}]`); (all?.[Math.min(at, all.length - 1)] ?? box.current?.querySelector<HTMLElement>("[data-out]"))?.focus(); });
  const why = (id: MemberId) => `Looks at ${lower(memberOf(id)!.lens)}.${compares && (id === "research" || (id === members[0] && !members.includes("research"))) ? " Compares you with your rivals." : ""}`;
  const who = (id: MemberId) => { const m = memberOf(id)!; return <><MemberFace id={id} size={36} /><div className="min-w-0 flex-1"><button type="button" aria-label={`About ${m.name}`} onClick={() => profile.open(id)} className="mr-2 rounded-tiny text-left font-medium underline decoration-line-3 underline-offset-[3px] hover:decoration-current">{m.name}</button><span className="inline-block">{m.title}</span><p className="text-pretty text-meta text-fg-2">{why(id)}</p></div></>; };
  const row = "flex items-start gap-3 px-4 py-2 @max-[560px]/page:flex-wrap";
  return (
    <div ref={box} className="flex flex-col gap-6">
      <div className="flex flex-col gap-2.5">
        <Card title="They sit" action={!same && <Button size="small" onClick={() => onChange(null)}>Use the suggested five</Button>}>
          <ul aria-label="Who sits" className="divide-y divide-line">{members.map((id, at) => { const m = memberOf(id)!; return <li key={id} className={row}>{who(id)}
            <div className="flex shrink-0 items-center gap-1 @max-[560px]/page:w-full @max-[560px]/page:pl-10">
              {away.length > 0 && <Menu wide trigger={<Button size="small" kind="ghost" icon="arrow-right-arrow-left" aria-label={`Swap ${m.name}`}>Swap</Button>} items={away.map((x) => ({ title: x.name, note: x.title, on: false, onClick: () => { onChange(members.map((y) => (y === id ? x.id : y))); after("out", at); } }))} />}
              <IconButton name="xmark" kind="ghost" data-out title={`Take ${m.name} out`} aria-disabled={least || undefined} className={cx("!size-7", least && "opacity-45")} onClick={() => { if (least) return; onChange(members.filter((y) => y !== id)); after("out", at); }} />
            </div></li>; })}</ul>
        </Card>
        <p role="status" className="text-fg-2">{plural(members.length, "member")}.{least ? ` ${NUMBERS[LEAST_MEMBERS]} is the least.` : most ? ` ${NUMBERS[MOST_MEMBERS]} is the most.` : ""} More members see more and take more credits.</p>
      </div>
      {away.length > 0 && <Card title="They could join"><ul aria-label="Who could join" className="divide-y divide-line">{away.map(({ id, name }, at) => <li key={id} className={row}>{who(id)}<div className="shrink-0 @max-[560px]/page:w-full @max-[560px]/page:pl-10"><Button size="small" icon="plus" data-add aria-label={`Add ${name}`} onClick={() => { onChange([...members, id]); after("add", at); }}>Add</Button></div></li>)}</ul></Card>}
      {profile.sheet}
    </div>
  );
}
