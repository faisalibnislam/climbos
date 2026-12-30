"use client";
// What a finished review and a finished result of a desk tool share: the advice on top, and the sheet that shares it with a link.
import { useData } from "@/lib/call";
import { Button, Copy, Field, Notice, Sheet, Switch } from "@/ui/kit";
import type { ReactNode } from "react";
import { useApp } from "./app";
import { later } from "./later";
import type { LinkSettings } from "./report-sharing";

const LinkAccess = later(() => import("./report-sharing").then((m) => m.LinkAccess), "Opening the choices");

/** The size of a heading inside a result. */
export const PART = "text-[18px] font-semibold leading-6 tracking-[-0.01em]";
/** The first thing to do and why, the steps after it, and what it rests on. */
export function DoFirst({ v, title = "Do this first", plain, after, children }: { v: { do_first: string; why: string; next: readonly string[] }; title?: string; /** Without the button that copies it, where something else is there to be copied. */ plain?: boolean; /** What has changed since it was written. */ after?: string; /** Ways to what it rests on. */ children?: ReactNode }) {
  return (
    <section aria-labelledby="first" className="rounded-card bg-lime-soft p-6 @max-[640px]/page:p-4">
      <h2 id="first" className="font-medium text-sage">{title}</h2>
      <p className="mt-1 max-w-[40ch] text-balance text-[26px] font-semibold leading-8 tracking-[-0.01em] @max-[640px]/page:text-[22px] @max-[640px]/page:leading-7">{v.do_first}</p>
      <p className="mt-2 max-w-[76ch] text-pretty text-[15px] leading-[22px]">{v.why}</p>
      {after && <p className="mt-2 max-w-[76ch] text-pretty font-medium">{after}</p>}
      {(!plain || children) && <div className="mt-4 flex flex-wrap items-center gap-2">{!plain && <Copy text={[`1. ${v.do_first}`, ...v.next.map((n, i) => `${i + 2}. ${n}`)].join("\n")} label={v.next.length ? "Copy the steps" : "Copy"} />}{children}</div>}
      {v.next.length > 0 && <div className="mt-5 border-t border-line-2 pt-4"><h3 className="font-medium">Then</h3><ol className="mt-1.5 flex flex-col gap-1.5">{v.next.map((n, i) => <li key={n} className="flex gap-3"><span aria-hidden className="w-4 shrink-0 font-medium tabular-nums text-fg-2">{i + 2}</span><span className="max-w-[76ch] text-pretty">{n}</span></li>)}</ol></div>}
    </section>
  );
}
/** Takes the eye and the keyboard to a part of the page, once it is drawn. */
export function goTo(id: string) { setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: "center" }), 40); setTimeout(() => document.getElementById(id)?.focus({ preventScroll: true }), 60); }

/** Turns the link of one thing on or off. */
export function ShareSheet({ what, sees, note, of, share, turn, busy, error, onClose }: { /** What it is called, such as "review". */ what: string; /** What whoever has the link sees. */ sees: string; /** What the link leaves out, if anything. */ note?: string | null; share: { share: string; host: string | null; access?: LinkSettings } | null; /** Whose link it is. */ of: { kind: "review" | "council" | "work"; id: string }; turn: (on: boolean) => void; busy: boolean; error: string | null; onClose: () => void }) {
  const { team } = useApp(), { data: t } = useData("teams.get", { team }), link = share ? (share.host ? `https://${share.host}/${share.share}` : `${location.origin}/r/${share.share}`) : null;
  return (
    <Sheet open title={`Share this ${what}`} onClose={onClose} footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4"><div><p>Anyone with the link</p><p className="text-meta text-fg-2">{sees}</p></div><Switch label="Share with a link" disabled={busy} on={link !== null} onChange={turn} /></div>
        {link && <div className="flex gap-2"><Field label="Link" value={link} onChange={() => {}} readOnly onFocus={(e) => e.currentTarget.select()} /><Copy text={link} label="Copy link" kind="primary" /></div>}
        {share && <LinkAccess key={share.share} kind={of.kind} id={of.id} access={share.access} />}
        {error && <Notice text={error} />}
        {note && <p className="text-meta text-fg-2">{note}</p>}
        <p className="text-meta text-fg-2">{t?.branding?.on ? `The page carries the ${t.branding.company} branding.` : "You can put your own logo on shared pages, in Settings under Branding."}</p>
      </div>
    </Sheet>
  );
}
