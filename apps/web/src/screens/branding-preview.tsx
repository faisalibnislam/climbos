"use client";
// What an email or a report looks like with the choices on the Branding page, also before they are saved. It comes from the code that makes the real ones, and stands in a frame that runs nothing and is a stranger to this page.
import { useCallback, useEffect, useRef, useState } from "react";
import { EMAILS, type EmailKind, type Wording } from "@climbos/engine/brand";
import { type Medium, previewPage, type Saved } from "@/lib/branding";
import { type Answer, call, Problem, useAct } from "@/lib/call";
import { Button, cx, Notice, Segmented, Select, Sheet, Waiting } from "@/ui/kit";
import { spends, type TeamId, useApp } from "./app";

/** What the preview shows. `end`: the end of it, where the last change is. */
export type See = { medium: Medium; kind: EmailKind; end: boolean };
export const EMAIL_NAMES: Record<EmailKind, { title: string; note: string }> = {
  report: { title: "New report", note: "To your client, when a report is ready" }, start: { title: "Confirm an audit", note: "To someone who asked for an audit" },
  ready: { title: "Audit is ready", note: "To the same person, with the results" }, hear: { title: "Confirm an address", note: "To whoever should hear about audit requests" },
};
const MEDIA = { email: "Email", report: "Shared report", pdf: "PDF" } as const, NONE: Wording = { subject: "", heading: "", message: "", button: "" };
/** How wide the page inside is. A PDF is as wide as its paper. */
const WIDTHS: Record<Medium, { computer: number; phone: number }> = { email: { computer: 680, phone: 375 }, report: { computer: 1080, phone: 375 }, pdf: { computer: 816, phone: 816 } };

/** What the server is asked for: an email with everything typed so far. */
const emailOf = (team: TeamId, kind: EmailKind, { company, color, footer, look, wordings }: Saved) => ({ team, kind, part: look, words: wordings[kind] ?? NONE, brand: { company, color, footer } });
type Shown = { medium: Medium; kind: EmailKind; html: string; from?: string; subject?: string };
async function drawn(team: TeamId, { medium, kind }: See, now: Saved): Promise<Shown> {
  if (medium === "email") { const m: Answer<"looks.preview"> = await call("looks.preview", emailOf(team, kind, now)); return { medium, kind, html: m.html, from: m.from, subject: m.subject }; }
  const { company, color, website, footer, look } = now;
  return { medium, kind, html: (await call("look.report", { team, medium, part: look, brand: { company, color, website, footer } })).html };
}

/** The least time between two questions, and how long a change waits for the next one. */
const EVERY = 400, SOON = 150, KEPT = 12;
/** The newest preview. One question at a time: what changes meanwhile is asked for next, and the last answer stays until there is a new one. */
function usePreview(team: TeamId, see: See, now: Saved) {
  const { medium, kind } = see, key = JSON.stringify([medium, medium === "email" ? kind : "", now.company, now.color, now.website, now.footer, now.look, medium === "email" ? now.wordings[kind] : null, now.pictures, now.fonts]);
  const [shown, setShown] = useState<Shown | null>(null), [asking, setAsking] = useState(0), [error, setError] = useState<string | null>(null);
  const newest = useRef({ key, see, now }), at = useRef({ here: true, flying: false, count: 0, last: 0, timer: undefined as ReturnType<typeof setTimeout> | undefined, kept: new Map<string, Shown>() }).current;
  newest.current = { key, see, now };
  const ask = useCallback(async () => {
    at.timer = undefined;
    if (at.flying) return;
    const o = newest.current;
    at.flying = true; at.last = Date.now(); setAsking(++at.count);
    try {
      const got = await drawn(team, o.see, o.now), want = newest.current.see;
      at.kept.set(o.key, got); if (at.kept.size > KEPT) at.kept.delete(at.kept.keys().next().value!);
      if (at.here && got.medium === want.medium && (got.medium !== "email" || got.kind === want.kind)) { setShown(got); setError(null); }
    } catch (e) { if (at.here && newest.current.key === o.key) setError(e instanceof Problem && e.message ? e.message : "The preview couldn’t be drawn."); }
    at.flying = false;
    if (!at.here) return;
    setAsking(0);
    if (newest.current.key !== o.key && !at.timer && !at.kept.has(newest.current.key)) at.timer = setTimeout(() => void ask(), SOON);
  }, [team, at]);
  useEffect(() => {
    clearTimeout(at.timer); at.timer = undefined; setError(null);
    const had = at.kept.get(key);
    if (had) { setShown(had); return; }
    at.timer = setTimeout(() => void ask(), at.last ? Math.max(SOON, at.last + EVERY - Date.now()) : 0);
  }, [key, ask, at]);
  useEffect(() => { at.here = true; return () => { at.here = false; clearTimeout(at.timer); }; }, [at]);
  return { shown, asking, error, again: () => { setError(null); void ask(); } };
}

/** A page that can't be loaded in full, such as one whose picture never comes, is shown after this long as it is. */
const PATIENCE = 3000;
/** The page. A new one loads behind the one that shows and takes its place when it is whole, so nothing goes white in between. */
function Frames({ html, title, width, height, scale }: { html: string; title: string; width: number; height: number; scale: number }) {
  const [docs, setDocs] = useState([{ id: 0, html }]), ids = useRef(0), last = docs.at(-1)!.id;
  useEffect(() => { setDocs((d) => (d.at(-1)!.html === html ? d : [d[0]!, { id: ++ids.current, html }])); }, [html]);
  const came = useCallback((id: number) => setDocs((d) => { const n = d.findIndex((x) => x.id === id); return n > 0 ? d.slice(n) : d; }), []);
  useEffect(() => { const t = setTimeout(() => came(last), PATIENCE); return () => clearTimeout(t); }, [last, came]);
  return <>{docs.map((d, n) => <iframe key={d.id} sandbox="" srcDoc={d.html} title={n ? "The next preview" : title} aria-hidden={n > 0 || undefined} tabIndex={n ? -1 : 0} onLoad={() => came(d.id)} className="absolute left-0 top-0 border-0 bg-white" style={{ width, height, transform: `scale(${scale})`, transformOrigin: "0 0", opacity: n ? 0 : 1 }} />)}</>;
}

type View = { phone: boolean; dark: boolean };
/** The page at its real width, made smaller to fit. An email has the lines of an inbox over it. */
function Picture({ shown, see, view: { phone, dark }, asking, error, again, className }: { shown: Shown | null; see: See; view: View; asking: number; error: string | null; again: () => void; className?: string }) {
  const box = useRef<HTMLDivElement>(null), [room, setRoom] = useState({ width: 0, height: 0 });
  useEffect(() => { const el = box.current!, look = () => setRoom({ width: el.clientWidth, height: el.clientHeight }), seen = new ResizeObserver(look); look(); seen.observe(el); return () => seen.disconnect(); }, []);
  const medium = shown?.medium ?? see.medium, least = WIDTHS[medium][phone ? "phone" : "computer"], scale = Math.min(1, (room.width || least) / least), width = phone || medium === "pdf" ? least : Math.max(least, room.width), html = shown && previewPage(shown.html, { medium, dark, end: see.end });
  return (
    <div className={cx("relative flex flex-col overflow-hidden rounded-card border border-line-2", dark && medium !== "pdf" ? "bg-[#1b1d1a] text-[#eceee9]" : "bg-[#e9e9e6] text-[#161815]", className)}>
      {medium === "email" && shown && <div className={cx("shrink-0 px-3.5 py-2", dark ? "bg-[#1b1d1a]" : "bg-white")}><p className="truncate text-meta opacity-75">{shown.from}</p><p className="truncate font-semibold">{shown.subject}</p></div>}
      <div ref={box} className="relative min-h-0 flex-1 overflow-hidden">
        {html && <div className="absolute inset-y-0" style={{ width: width * scale, left: Math.max(0, (room.width - width * scale) / 2) }}><Frames html={html} title={`Preview: ${medium === "email" ? EMAIL_NAMES[shown.kind].title : MEDIA[medium]}`} width={width} height={room.height / scale} scale={scale} /></div>}
      </div>
      {error ? <div className="absolute inset-x-2 bottom-2"><Notice text={error}><Button size="small" onClick={again}>Try again</Button></Notice></div>
        : asking > 0 && <Waiting key={asking} text="Drawing the preview" className="pointer-events-none absolute inset-x-0 bottom-0 bg-surface px-3.5 py-2" />}
    </div>
  );
}

/** The preview with what chooses it. Where there is no room beside the choices it stands above them, and only the picture stays in sight. */
export function Preview({ see, onSee, now }: { see: See; onSee: (s: Partial<See>) => void; now: Saved }) {
  const { team, role } = useApp(), [view, setView] = useState<View>({ phone: false, dark: false }), [large, setLarge] = useState(false), preview = usePreview(team, see, now), { busy, error, act } = useAct(), [sent, setSent] = useState<string | null>(null);
  useEffect(() => setSent(null), [see.kind, see.medium]);
  const picture = (className: string) => <Picture {...preview} see={see} view={view} className={className} />;
  const controls = (
    <div className="flex flex-col gap-2">
      <Segmented label="What the preview shows" value={see.medium} options={(["email", "report", "pdf"] as const).map((id) => ({ id, title: MEDIA[id] }))} onChange={(medium) => onSee({ medium, end: false })} />
      {see.medium !== "pdf" && <div className="flex gap-2">
        {see.medium === "email" && <Select label="Email in the preview" value={see.kind} options={EMAILS} title={(k) => EMAIL_NAMES[k].title} note={(k) => EMAIL_NAMES[k].note} onChange={(kind) => onSee({ kind, end: false })} className="min-w-0 !max-w-72 flex-1" />}
        <Segmented label="Width" value={view.phone ? "phone" : "computer"} options={[{ id: "computer", title: "Computer", icon: "laptop" }, { id: "phone", title: "Phone", icon: "mobile" }]} onChange={(w) => setView({ ...view, phone: w === "phone" })} />
        <Segmented label="Light or dark" value={view.dark ? "dark" : "light"} options={[{ id: "light", title: "Light", icon: "sun" }, { id: "dark", title: "Dark", icon: "moon" }]} onChange={(d) => setView({ ...view, dark: d === "dark" })} />
      </div>}
    </div>
  );
  const send = () => void act(async () => { setSent(null); setSent(await call("looks.test", emailOf(team, see.kind, now))); });
  return (
    <section aria-label="Preview" className="contents @min-[750px]/page:sticky @min-[750px]/page:top-0 @min-[750px]/page:order-2 @min-[750px]/page:flex @min-[750px]/page:flex-col @min-[750px]/page:gap-2.5 @min-[750px]/page:self-start">
      {controls}
      <div className="sticky -top-5 z-10 -mx-1 bg-surface px-1 py-1 @min-[750px]/page:static @min-[750px]/page:m-0 @min-[750px]/page:p-0">{picture("h-52 @min-[750px]/page:h-[clamp(280px,calc(100dvh-385px),760px)]")}</div>
      <div className="flex flex-col gap-2">
        {!now.on && <p className="text-meta text-fg-2">Not used yet: “Use our branding” is off.</p>}
        {see.medium === "email" && view.dark && <p className="text-meta text-fg-2">Most mail apps keep your colors in the dark. Gmail and Outlook may darken them.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button icon="magnifying-glass" onClick={() => setLarge(true)}>See it larger</Button>
          {see.medium === "email" && spends(role) && <Button icon="paper-plane" disabled={busy} onClick={send}>{busy ? "Sending…" : "Send me a test"}</Button>}
        </div>
        {sent && <Notice tone="sage" text={`Sent to ${sent}.`} />}{error && <Notice text={error} />}
      </div>
      <Sheet title="Preview" open={large} onClose={() => setLarge(false)} width="max-w-[1140px]" footer={<Button kind="primary" onClick={() => setLarge(false)}>Done</Button>}>
        <div className="flex flex-col gap-3">{controls}{picture("h-[calc(100dvh-292px)] min-h-64")}</div>
      </Sheet>
    </section>
  );
}
