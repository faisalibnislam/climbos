"use client";
// One thing to do in a list: what it is, where, the fix, and the buttons that deal with it. Home, a website's page and a report share it.
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { title, type FindingArea, type Severity } from "@climbos/engine";
import { call, refresh, useAct, type Answer } from "@/lib/call";
import { fixText } from "@/lib/website";
import { projectHref } from "@/lib/where";
import { Button, Copy, cx, Icon, type IconName, Notice, Tag } from "@/ui/kit";
import { spends, useApp } from "./app";
import { severity } from "./problem-looks";
import { called } from "@/lib/called";

export type Problem = Answer<"problems.list">[number];
export const TONE = { red: "bg-red-soft text-red", amber: "bg-amber-soft text-amber", green: "bg-lime-soft text-sage", gray: "bg-hover text-fg-2" } as const;

export function Item({ tight, icon, tone, name, href, where, tag, children, actions }: { /** Less air, where several must fit on the first screen. */ tight?: boolean; icon: IconName; tone: keyof typeof TONE; name: string; href?: string; where: ReactNode; tag?: ReactNode; children?: ReactNode; actions: ReactNode }) {
  return (
    <li className={cx("flex gap-3.5 px-4 @max-[640px]/page:flex-col @max-[640px]/page:gap-3", tight ? "py-3" : "py-4")}>
      <span aria-hidden className={cx("grid size-9 shrink-0 place-items-center rounded-control @max-[640px]/page:hidden", TONE[tone])}><Icon name={icon} size={16} /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">{href ? <Link href={href} className="min-h-6 text-title hover:underline">{name}</Link> : <span className="text-title">{name}</span>}{tag}</div>
        <p className="text-meta text-fg-2">{where}</p>
        {children && <div className={cx("text-pretty", tight ? "mt-1 max-w-[88ch]" : "mt-1.5 max-w-[72ch]")}>{children}</div>}
      </div>
      <div className="flex shrink-0 flex-wrap items-start gap-2 @max-[640px]/page:[&>*]:h-11">{actions}</div>
    </li>
  );
}

export function ProblemItem({ p, first, here, onFixed }: { p: Problem; first: boolean; /** On its website's own page, which needn't be named again. */ here?: boolean; onFixed: (p: Problem) => void }) {
  const { role } = useApp(), look = severity[p.severity as Severity] ?? severity.low;
  return (
    <Item icon={look.icon} tone={look.tone} name={p.title} href={`/app/tests/${p.run}?tab=findings#${p.finding}`} tag={<Tag text={title("severity", p.severity)} tone={look.tone} />}
      where={<>{here ? title("finding", p.area as FindingArea) : <Link href={projectHref(p.host)} className="inline-flex min-h-6 items-center hover:underline">{called(p)}</Link>}{p.back ? ". Came back after it was fixed" : p.times > 1 ? `. Seen in ${p.times} tests` : ""}{p.copy ? ". Last seen in a saved copy" : ""}</>}
      actions={<>{p.fix && <Copy text={fixText(p)} label="Copy the fix" kind={first ? "primary" : undefined} />}{spends(role) && <Button icon="circle-check" onClick={() => onFixed(p)}>Mark as fixed</Button>}</>}>
      {p.fix && <p><span className="font-medium">Fix:</span> {p.fix}</p>}
    </Item>
  );
}

/** Marking a problem as fixed: how, and what to show above the list, with Undo. */
export function useMarked() {
  const { team } = useApp(), { busy, error, act } = useAct(), [fixed, setFixed] = useState<Problem | null>(null);
  const mark = (p: Problem, on: boolean) => void act(async () => { await call("problems.mark", { team, key: p.key, fixed: on }); setFixed(on ? p : null); refresh("problems.list", "projects.list"); });
  return { mark, told: <><div aria-live="polite">{fixed && <div className="mb-3"><Notice tone="sage" text={`“${fixed.title}” is marked as fixed.`}><Button size="small" kind="ghost" disabled={busy} onClick={() => mark(fixed, false)}>Undo</Button></Notice></div>}</div>{error && <div className="mb-3"><Notice text={error} /></div>}</> };
}
