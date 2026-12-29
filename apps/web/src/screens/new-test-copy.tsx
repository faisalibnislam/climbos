"use client";
// The saved copy of a website in New test: a last resort for one that lets neither climbOS nor many visitors in. This Mac saves it, the person looks its pages over, and only then it goes to climbOS. Nothing of it shows in a browser.
import { useEffect, useRef, useState } from "react";
import { call, Problem, refresh, type Answer, useAct, useData } from "@/lib/call";
import { wanted } from "@/lib/copy-wanted";
import { plural } from "@/lib/format";
import { askMac, type CopyLook, type CopySent } from "@/lib/mac";
import { Button, Check, Confirm, cx, IconButton, Meter, Notice, Row, Select, Share, Sheet, Switch, TextArea, Waiting } from "@/ui/kit";
import { type Draft, type TeamId, useApp } from "./app";

export type SavedNow = NonNullable<Answer<"copies.ofHost">>;
/** What a copy holds and what it doesn't, said wherever one is chosen. */
export const WITHOUT = "Cart, checkout, search and sign-in aren’t part of it. Its grade stays apart from the website’s own.";
export const day = (at: number) => new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long" }).format(new Date(at));
const LEAST = 3, MOST_ALSO = 5;
type Page = CopyLook["pages"][number];
/** The copy this Mac is saving, kept while the person is elsewhere in climbOS and through a reload: the helper goes on with it either way. */
type Going = { copy: string; host: string; team: string };
const KEY = "climbos-copy", kept = (): Going | null => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Going | null; } catch { return null; } };
const keep = (g: Going | null) => { try { if (g) sessionStorage.setItem(KEY, JSON.stringify(g)); else sessionStorage.removeItem(KEY); } catch { /* then it lasts as long as this page */ } };

/** Asks the Mac, and says what went wrong in its own words. */
async function ask<T>(args: Parameters<typeof askMac<"copy">>[1]): Promise<T> {
  const r = await askMac("copy", args) as { problem?: string | null } | null;
  if (r && typeof r.problem === "string" && !("stage" in r)) throw new Problem("mac", r.problem);
  return r as T;
}

/** The website's copy, and what New test needs to know of it. `on` is whether visitors go through it. */
export function useSavedCopy(d: Draft, host: string, may: boolean) {
  const { team } = useApp(), { data, error } = useData("copies.ofHost", may && host ? { team, host } : null), copy = data ?? null;
  return { copy, on: may && Boolean(d.copy) && copy !== null, /** Chosen, and not looked up yet. */ asking: may && Boolean(d.copy) && host !== "" && data === undefined && !error };
}

/** Under “When and where”: go through the website or its saved copy, and save one. */
export function CopyRows({ d, set, url, host, copy, needsMore }: { d: Draft; set: (part: Partial<Draft>) => void; url: string | null; host: string; copy: SavedNow | null; /** Why the task can’t be done in a copy, or null. */ needsMore: string | null }) {
  const { team } = useApp(), [open, setOpen] = useState(() => { const now = wanted.now; wanted.now = false; return now; }), [going, setGoing] = useState<Going | null>(() => { const g = typeof window === "undefined" ? null : kept(); return g?.team === team ? g : null; }), [drop, setDrop] = useState(false), { busy, error, act } = useAct();
  const track = (g: Going | null) => { keep(g); setGoing(g); }, on = Boolean(d.copy) && copy !== null, mine = going?.host === host;
  return (
    <>
      {copy && <Row title="Visitors go through" note={on ? `Saved ${day(copy.at)}, ${plural(copy.pages, "page")}. ${WITHOUT}` : `There is a saved copy from ${day(copy.at)}, for when the website doesn’t let them in.`}>
        <Select label="Visitors go through" value={on ? "copy" : "website"} options={["website", "copy"] as const} title={(v) => (v === "copy" ? "Saved copy" : "The website")} onChange={(v) => set({ copy: v === "copy" ? {} : undefined })} />
      </Row>}
      {on && copy && <Row title={<span className="text-fg-2">climbOS keeps it until {day(copy.until)}.</span>}><Button disabled={!url} onClick={() => setOpen(true)}>Save again…</Button><IconButton name="trash" kind="ghost" title="Delete the saved copy" onClick={() => setDrop(true)} /></Row>}
      {on && (needsMore || d.copy?.ends) && <Row title="End the task where the copy ends" note={needsMore ?? "Visitors press the button that would go on, and that counts as done."}><Switch label="End the task where the copy ends" on={Boolean(d.copy?.ends)} onChange={(ends) => set({ copy: ends ? { ends: true } : {} })} /></Row>}
      {!on && <Row title={copy ? <span className="text-fg-2">The website looks different now?</span> : "Saved copy"} note={copy ? undefined : "For a website that lets neither climbOS nor many visitors in. This Mac saves its pages once, and visitors go through those."}><Button disabled={!url} onClick={() => setOpen(true)}>{mine ? "Show the copy…" : copy ? "Save again…" : "Save a copy…"}</Button></Row>}
      {error && <div className="px-4 py-2.5"><Notice text={error} /></div>}
      {open && url && <SaveCopy url={url} host={host} going={mine ? going : null} track={track} onClose={() => setOpen(false)} onKept={() => { set({ copy: d.copy ?? {} }); setOpen(false); }} />}
      <Confirm open={drop} title="Delete the saved copy?" text="Tests on it that are still going finish first. Their reports stay." onClose={() => setDrop(false)} busy={busy ? "Deleting the saved copy" : undefined} actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { await call("copies.remove", { team, id: copy!.id }); set({ copy: undefined }); refresh("copies.ofHost"); }) }]} />
    </>
  );
}

/** What the person typed under “Pages that must be in it”: an address or a path on each line. */
export const alsoOf = (typed: string, url: string): string[] => typed.split(/\n/).map((l) => l.trim()).filter(Boolean).map((l) => { try { return new URL(/^https?:\/\//i.test(l) ? l : l.startsWith("/") ? l : l.includes(".") && !l.includes(" ") ? `https://${l}` : `/${l}`, url).href; } catch { return l; } });
const left = (s: number | null) => (s === null ? "" : s < 60 ? ", less than a minute left" : `, about ${plural(Math.round(s / 60), "minute")} left`);

function SaveCopy({ url, host, going, track, onClose, onKept }: { url: string; host: string; going: Going | null; track: (g: Going | null) => void; onClose: () => void; onKept: () => void }) {
  const { team } = useApp(), [may, setMay] = useState(false), [typed, setTyped] = useState(""), [look, setLook] = useState<CopyLook | null>(null), [pages, setPages] = useState<Page[]>([]), [out, setOut] = useState<ReadonlySet<number>>(new Set()), [sending, setSending] = useState<number | null>(null), { busy, error, setError, act } = useAct();
  const copy = going?.copy ?? null, have = useRef(0), also = alsoOf(typed, url), tooMany = also.length > MOST_ALSO;
  // The helper is asked how it goes every second: it tells nobody by itself, and goes on when nobody asks.
  useEffect(() => {
    if (!copy) return;
    let over = false, timer: ReturnType<typeof setTimeout> | undefined;
    have.current = 0;
    const next = async () => {
      let again = true;
      try {
        const now = await ask<CopyLook>({ do: "look", copy, have: have.current });
        if (over) return;
        if (now.pages.length) { have.current += now.pages.length; setPages((all) => [...all.filter((p) => !now.pages.some((x) => x.n === p.n)), ...now.pages]); }
        setLook(now); setSending((s) => (s === null ? null : now.sending ?? s));
        again = now.stage === "saving" || now.sending !== null;
      } catch (e) { if (over) return; again = false; track(null); setLook(null); setPages([]); setError(e instanceof Error ? e.message : String(e)); }
      if (again && !over) timer = setTimeout(() => void next(), 1000);
    };
    void next();
    return () => { over = true; clearTimeout(timer); };
  }, [copy, sending === null]); // eslint-disable-line react-hooks/exhaustive-deps -- asked anew when another copy begins, and while one is sent
  const forget = () => { const was = copy; track(null); setLook(null); setPages([]); setOut(new Set()); if (was) void ask({ do: "drop", copy: was }).catch(() => undefined); };
  const begin = () => act(async () => { const { copy } = await ask<{ copy: string }>({ do: "begin", url, also }); setPages([]); setOut(new Set()); setLook(null); track({ copy, host, team }); });
  const send = () => act(async () => {
    setSending(0);
    try {
      const to = await call("copies.uploadUrl", { team, url }), sent = await ask<CopySent>({ do: "send", copy: copy!, without: [...out], to });
      // From here on this Mac has nothing of it any more.
      track(null);
      await call("copies.add", { team, file: sent.file as never, url: sent.url, at: sent.at, asked: sent.asked, pages: sent.pages });
      refresh("copies.ofHost"); onKept();
    } finally { setSending(null); }
  });
  const stage = !copy ? "start" : sending !== null ? "sending" : (look?.stage ?? "saving"), kept = pages.length - out.size, notes = <>
    {look?.asked && look.stage === "ready" && <Notice tone="amber" text={`${host} asked for proof of a person or turned climbOS away, so climbOS stopped there. ${plural(pages.length, "page")} ${pages.length === 1 ? "is" : "are"} enough for a copy.`} />}
    {look && look.stage === "ready" && look.missed.length > 0 && <Notice tone="amber" text={`${look.missed.length === 1 ? "This page" : "These pages"} didn’t open: ${look.missed.map((u) => { try { return new URL(u).pathname; } catch { return u; } }).join(", ")}.`} />}
  </>;
  const footer = {
    start: <><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !may || tooMany}>Save the pages</Button></>,
    saving: <><Button onClick={forget}>Stop</Button><Button onClick={onClose}>Go on without this window</Button></>,
    ready: <><Button onClick={forget}>Throw it away</Button><Button kind="primary" type="submit" disabled={busy || kept < LEAST}>Use {plural(kept, "page")}</Button></>,
    sending: <Button onClick={onClose}>Go on without this window</Button>,
    failed: <><Button onClick={() => { forget(); onClose(); }}>Close</Button><Button kind="primary" onClick={forget}>Try again</Button></>,
    stopped: <Button onClick={() => { forget(); onClose(); }}>Close</Button>,
  }[stage];
  return (
    <Sheet open title={`Save a copy of ${host}`} width={stage === "ready" || stage === "saving" ? "max-w-[820px]" : "max-w-[520px]"} onClose={onClose} onSubmit={() => { if (stage === "start" && may && !tooMany) void begin(); else if (stage === "ready" && kept >= LEAST) void send(); }} footer={footer}>
      <div className="flex flex-col gap-4">
        {error && <Notice text={error} />}
        {stage === "start" && <>
          <p className="text-pretty">This Mac opens up to 25 pages of the website, one after another, and keeps them as they look on a computer and on a phone. That takes about five minutes. You look the pages over before anything is sent to climbOS.</p>
          <p className="text-pretty text-fg-2">{WITHOUT} Your own sign-ins aren’t used. If the website asks for proof of a person, climbOS stops there.</p>
          <div className="flex flex-col gap-1.5"><span className="font-medium">Pages that must be in it</span><TextArea label="Pages that must be in it" placeholder={"/pricing\n/products/tall-mug"} value={typed} onChange={setTyped} /><p className={cx("text-meta", tooMany ? "text-amber" : "text-fg-2")}>{tooMany ? `Up to ${MOST_ALSO} pages, and there are ${also.length} here.` : "One on each line, up to 5. You can leave this empty."}</p></div>
          <Check label="I may test this website" on={may} onChange={setMay} note="It is yours, or its owner said yes." />
        </>}
        {stage === "saving" && (look && look.done > 0 ? <Share value={Math.min(99, Math.round((look.done / look.most) * 100))} text={`Page ${Math.min(look.done + 1, look.most)} of up to ${look.most}${look.now && look.now !== "/" ? `, ${look.now}` : ""}${left(look.left)}`} says="Saving the pages" /> : <Waiting text="Opening the website" now />)}
        {stage === "sending" && (sending ? <Share value={Math.min(99, Math.round(sending * 100))} text="Sending the copy to climbOS" /> : <Waiting text="Getting the copy ready" now />)}
        {(stage === "failed" || stage === "stopped") && <Notice text={look?.problem ?? "The copy was stopped."} />}
        {stage === "ready" && <><p className="text-pretty">Look the pages over. Turn off what visitors shouldn’t see, such as anything private. A copy needs at least {LEAST} pages.</p>{notes}</>}
        {(stage === "ready" || stage === "saving") && pages.length > 0 && <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">{pages.map((p) => <PageCard key={p.n} p={p} on={!out.has(p.n)} set={stage === "ready" ? (on) => setOut((all) => { const next = new Set(all); if (on) next.delete(p.n); else next.add(p.n); return next; }) : null} />)}</ul>}
      </div>
    </Sheet>
  );
}
function PageCard({ p, on, set }: { p: Page; on: boolean; set: ((on: boolean) => void) | null }) {
  const path = (() => { try { return new URL(p.url).pathname; } catch { return p.url; } })(), name = p.title.trim() || path;
  return (
    <li className={cx("flex min-w-0 flex-col overflow-hidden rounded-card border border-line-2 bg-surface", !on && "opacity-55")}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a small picture this Mac just made, never the page itself */}
      <img src={`data:image/jpeg;base64,${p.picture}`} alt="" className="aspect-[8/5] w-full border-b border-line object-cover object-top" />
      <div className="flex items-center gap-2 p-2.5"><div className="min-w-0 flex-1"><p className="truncate font-medium">{name}</p><p className="truncate text-meta text-fg-2">{path}</p></div>{set && p.n > 0 && <Switch label={`Keep ${name}`} on={on} onChange={set} />}</div>
    </li>
  );
}
