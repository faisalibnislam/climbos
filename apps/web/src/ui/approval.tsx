"use client";
// The yes before anything with recipients, a cost or many records. It names what, who, when and how much.
import { useState, type ReactNode } from "react";
import { useAct } from "@/lib/call";
import { money } from "@/lib/format";
import { Button, cx, Icon, Notice, Sheet, TextArea } from "./kit";
import { Combobox, type Option } from "./combobox";
import { useOnline } from "./states";
import { toast } from "./toast";

export type Ready = { state: "pass" | "warn" | "stop"; text: string; fix?: { title: string; onClick: () => void } };
export function ApprovalSheet({ open, onClose, title, what, from, to, cost, when, checks = [], act, ask }: {
  open: boolean; onClose: () => void; title: string; what: ReactNode; from?: string;
  to?: { count: number; noun: string; who: string; left?: { count: number; why: string }[]; onSee?: () => void };
  /** Micro-dollars. null means free. */ cost?: { amount: number | null; note?: string }; when?: string; checks?: Ready[];
  /** hold: seconds to change their mind after the yes. */ act: { title: string; doing: string; danger?: boolean; hold?: number; holding?: string; run: () => Promise<void> };
  /** For someone who can't say yes: who can, and how to ask them. */ ask?: { admins: Option[]; run: (admin: string, note: string) => Promise<void> };
}) {
  const { busy, error, act: go } = useAct(), online = useOnline(), [who, setWho] = useState<string | null>(null), [note, setNote] = useState(""), stopped = checks.some((c) => c.state === "stop"), admin = who ?? ask?.admins[0]?.id ?? null;
  const yes = () => void go(async () => {
    if (ask) { if (!admin) return; await ask.run(admin, note.trim()); onClose(); toast({ text: "Asked. It’s waiting for their yes." }); return; }
    if (!act.hold) { await act.run(); onClose(); return; }
    let off = false; const seconds = act.hold;
    const timer = setTimeout(() => { if (!off) void act.run().catch((e: unknown) => toast({ text: e instanceof Error ? e.message : "That didn’t work. Nothing was sent.", tone: "red" })); }, seconds * 1000);
    toast({ text: `${act.holding ?? act.doing} in ${seconds} seconds.`, seconds, action: { title: "Stop", onClick: () => { off = true; clearTimeout(timer); toast({ text: "Stopped. Nothing was sent." }); } } });
    onClose();
  });
  const row = (label: string, inside: ReactNode) => <div className="grid grid-cols-[72px_1fr] gap-3 py-1.5"><dt className="text-fg-2">{label}</dt><dd className="min-w-0 break-words tabular-nums">{inside}</dd></div>;
  return (
    <Sheet open={open} title={title} width="max-w-[520px]" onClose={() => { if (!busy) onClose(); }} onSubmit={yes} footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" kind={act.danger && !ask ? "destructive" : "primary"} disabled={busy || stopped || !online || (ask && !admin)}>{busy ? (ask ? "Asking…" : `${act.doing}…`) : ask ? "Ask for approval" : act.title}</Button></>}>
      <div className="flex flex-col gap-3">
        {error && <Notice text={error} />}{!online && <Notice tone="amber" text="You’re offline. Nothing was sent." />}
        <dl>
          {row("What", what)}
          {to && row("To", <><div className="flex flex-wrap items-baseline justify-between gap-2"><span><b className="font-semibold">{to.count.toLocaleString()}</b> {to.noun} in {to.who}</span>{to.onSee && <button type="button" onClick={to.onSee} className="rounded-tiny text-sage hover:underline">See them</button>}</div>{to.left?.filter((l) => l.count > 0).map((l) => <div key={l.why} className="text-fg-2">{l.count.toLocaleString()} left out: {l.why}</div>)}</>)}
          {from && row("From", from)}{when && row("When", when)}{cost && row("Cost", <>{cost.amount === null ? "Free" : money(cost.amount)}{cost.note && <span className="text-fg-2"> {cost.note}</span>}</>)}
        </dl>
        {checks.length > 0 && <ul className="flex flex-col gap-1.5 border-t border-line-2 pt-3">{checks.map((c) => <li key={c.text} className={cx("flex items-start gap-2", c.state === "stop" ? "text-red" : c.state === "warn" && "text-amber")}><Icon name={c.state === "pass" ? "check" : c.state === "warn" ? "triangle-exclamation" : "circle-xmark"} size={12} className={cx("mt-1", c.state === "pass" && "text-sage")} label={{ pass: "Ready", warn: "Worth a look", stop: "In the way" }[c.state]} /><span className="flex-1">{c.text}</span>{c.fix && <button type="button" onClick={c.fix.onClick} className="shrink-0 rounded-tiny text-sage hover:underline">{c.fix.title}</button>}</li>)}</ul>}
        {ask && <div className="flex flex-col gap-2 border-t border-line-2 pt-3"><p className="text-fg-2">An admin says yes to this. Who should look at it?</p><Combobox label="Ask" value={admin} options={ask.admins} onChange={setWho} className="w-full" /><TextArea label="Note" placeholder="Anything they should know" value={note} onChange={setNote} rows={2} /></div>}
      </div>
    </Sheet>
  );
}
