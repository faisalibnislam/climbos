"use client";
// Finds the addresses that will bounce, at the moment it matters. Shown only while email checks are open.
import { parse } from "@climbos/email";
import { EMAIL } from "@climbos/cloud/money";
import Link from "next/link";
import { useEffect, useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { money, plural } from "@/lib/format";
import { Split } from "@/ui/chart";
import { Button, ButtonLink, Notice, Sheet, Waiting } from "@/ui/kit";
import { Job } from "@/ui/progress";
import { useApp } from "./app";

export function useEmailChecks() { const { team } = useApp(), { data } = useData("emails.lists", { team }); return data?.open === true; }
/** Checks these addresses after a yes that names the price. `find` is asked for them when the window opens. */
export function EmailCheckSheet({ name, find, onClose }: { name: string; find: () => Promise<string[]>; onClose: () => void }) {
  const { team } = useApp(), [list, setList] = useState<string[] | null>(null), [problem, setProblem] = useState(""), [id, setId] = useState<string | null>(null), [over, setOver] = useState(false), { data: credit } = useData("credits.balance", { team }), { data: l } = useData("emails.get", id ? { team, uuid: id } : null, over ? undefined : 1500), { busy, error, act } = useAct();
  useEffect(() => { let here = true; void find().then((a) => here && setList([...new Set(a.map((x) => x.trim().toLowerCase()).filter((x) => parse(x)))]), (e: unknown) => here && setProblem(e instanceof Error ? e.message : "The addresses can’t be read.")); return () => { here = false; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const done = l && l.status !== "checking"; useEffect(() => { if (done) { setOver(true); refresh("emails.lists", "credits.balance"); } }, [done]);
  const n = list?.length ?? 0, cost = n * EMAIL, left = credit ? Math.max(0, credit.balance - credit.held) : null, short = left !== null && cost > left, what = plural(n, "address", "addresses");
  return (
    <Sheet open title="Check these addresses?" onClose={onClose} onSubmit={() => { if (list && n && !id) void act(async () => { const s = await call("emails.start", { team, name, single: false, addresses: list }); setId(s.uuid); refresh("emails.lists", "home.jobs"); }); }}
      footer={id ? <><ButtonLink href={`/app/email/lists/${id}`}>Open the list</ButtonLink><Button kind="primary" onClick={onClose}>{done ? "Done" : "Close"}</Button></> : <><Button onClick={onClose}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || !n || short}>{busy ? "Starting…" : `Check ${what}`}</Button></>}>
      <div className="flex flex-col gap-3">{(error || problem) && <Notice text={error || problem} />}
        {id ? !l ? <Waiting text="Starting the check" /> : !done ? <Job text="Checking addresses" done={l.done} total={l.total} slow="Many addresses at one company take longer, because its mail server is asked slowly." canLeave />
          : <Split parts={[{ id: "ok", label: "Deliverable", value: l.counts.deliverable, color: "var(--leaf)" }, { id: "risky", label: "Risky", value: l.counts.risky, color: "var(--amber)" }, { id: "bad", label: "Undeliverable", value: l.counts.undeliverable, color: "var(--red)" }, { id: "unknown", label: "Unknown", value: l.counts.unknown, color: "var(--fg-3)" }]} />
          : !list ? !problem && <Waiting text="Collecting the addresses" /> : !n ? <p className="text-fg-2">None of them has an email address.</p>
          : <><p>{what} · up to {money(cost)}{left !== null && <> · you have {money(left)} of credit</>}</p><p className="text-fg-2">{money(EMAIL * 1000)} for 1,000 checks. Checks without an answer are free.</p>{short && <Notice tone="amber" text={`This needs up to ${money(cost)}, and you have ${money(left!)} of credit left.`}><Link href="/app/settings/credits" className="shrink-0 font-medium underline underline-offset-2">Credit</Link></Notice>}</>}
      </div>
    </Sheet>
  );
}
