"use client";
// The Design council, who they are on screen. Wherever one of them speaks, their job stands below the name, and that nobody of flesh and blood said it.
import { COUNCIL_SIMULATED, memberOf, type Member, type MemberId } from "@climbos/engine/council-parts";
import { useState, type ReactNode } from "react";
import { Button, cx, Icon, Sheet } from "@/ui/kit";

/** A member's portrait: someone who doesn't exist, and none of the visitors' or critics' faces. Their name always stands beside it. */
export function MemberFace({ id, size = 32, className }: { id: string; size?: number; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return memberOf(id) ? <img src={`/council/${id}.webp`} alt="" width={size} height={size} className={cx("shrink-0 rounded-full bg-surface-2", className)} /> : <span className={cx("grid shrink-0 place-items-center rounded-full bg-surface-2 text-fg-2", className)} style={{ width: size, height: size }}><Icon name="user" size={size * 0.45} /></span>;
}
/** Who says what follows: face, name, job, and that they are simulated. */
export function Speaker({ id, size = 32, more, children }: { id: string; size?: number; /** After it in the small line. */ more?: string; /** At the end of the line. */ children?: ReactNode }) {
  const m = memberOf(id);
  return <div data-speaks={id} className="flex min-w-0 items-center gap-2.5"><MemberFace id={id} size={size} /><div className="min-w-0 flex-1"><p className="font-medium leading-5">{m?.name ?? id}</p><p className="text-pretty text-meta text-fg-2">{m ? `${m.title} · ` : ""}{COUNCIL_SIMULATED}{more && ` · ${more}`}</p></div>{children}</div>;
}
/** Who said something that stands in a row of its own, as small faces. Their names are read out, and shown on hover. */
export function Faces({ ids, size = 24 }: { ids: readonly string[]; size?: number }) {
  const said = `${new Intl.ListFormat("en").format(ids.map((id) => memberOf(id)?.name ?? id))}, ${ids.length > 1 ? "simulated members" : COUNCIL_SIMULATED.toLowerCase()}`;
  return <span data-speaks={ids.join(" ")} title={said} className="flex shrink-0 -space-x-1.5"><span className="sr-only">{said}</span>{ids.map((id) => <MemberFace key={id} id={id} size={size} className="ring-2 ring-surface" />)}</span>;
}
/** Everything there is to know of a member. */
export function ProfileOf({ m }: { m: Member }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-4"><MemberFace id={m.id} size={80} /><div className="min-w-0"><p className="text-title">{m.title}</p><p className="text-fg-2">{m.years} years in the work</p><p className="text-meta text-fg-2">{COUNCIL_SIMULATED}</p></div></div>
      <dl className="flex flex-col gap-3.5">{([["Looks at", `${m.lens}.`], ["Career", m.past], ["Temper", m.temper], ["Believes", m.holds], ["Can’t stand", m.dislikes]] as const).map(([name, says]) => <div key={name}><dt className="font-medium">{name}</dt><dd className="text-pretty text-fg-2">{says}</dd></div>)}
        <div><dt className="font-medium">Asks of every design</dt><dd><ul className="mt-0.5 flex list-disc flex-col gap-1 pl-5 text-fg-2 marker:text-fg-3">{m.asks.map((a) => <li key={a} className="text-pretty">{a}</li>)}</ul></dd></div></dl>
    </div>
  );
}
/** The profile in a sheet. `open` shows it, and closing gives the keyboard back to whatever was pressed. */
export function useProfile() {
  const [id, setId] = useState<MemberId | null>(null), [last, setLast] = useState<MemberId>("product"), m = memberOf(id ?? last)!;
  return { open: (who: MemberId) => { setLast(who); setId(who); }, sheet: <Sheet open={id !== null} title={m.name} onClose={() => setId(null)} footer={<Button kind="primary" onClick={() => setId(null)}>Done</Button>}><ProfileOf m={m} /></Sheet> };
}
