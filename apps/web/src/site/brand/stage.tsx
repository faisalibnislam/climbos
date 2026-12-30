"use client";
// The player for a logo animation: the logo at rest, its controls, and a chart of what moves when.
import { useEffect, useRef, useState } from "react";
import { Button, Segmented, Slider } from "@/ui/kit";
import { cx } from "../look";
import { LogoReveal, type Player } from "./reveal";
import { lengthOf, SCORE, seconds, type Kind } from "./score";

const GROUNDS = [{ id: "light", title: "Light" }, { id: "dark", title: "Dark" }] as const;
export function Stage({ kind, name }: { kind: Kind; name: string }) {
  const player = useRef<Player>(null), total = lengthOf(kind), { rows, moves } = SCORE[kind], whole = kind === "signature";
  const [now, setNow] = useState(total), [playing, setPlaying] = useState(false), [tone, setTone] = useState<"light" | "dark">("light");
  // The first time it comes into view it plays by itself, once, from a start that is set while it is still out of sight.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || box.current!.getBoundingClientRect().top < innerHeight) return;
    player.current?.seek(0); const o = new IntersectionObserver(([e]) => { if (e!.isIntersecting) { player.current?.play(); o.disconnect(); } }, { threshold: 0.6 });
    o.observe(box.current!); return () => o.disconnect();
  }, []);
  const logo = <LogoReveal kind={kind} tone={tone} player={player} onTime={setNow} onState={setPlaying} className={whole ? "h-auto w-[min(82%,640px)]" : "h-auto w-[120px] sm:w-[164px]"} />;
  return (
    <div className="overflow-hidden rounded-panel border border-line-2 bg-surface shadow-xs">
      <div ref={box} className={cx("grid place-items-center border-b border-line-2", tone === "dark" ? "bg-ink" : "bg-surface", whole ? "min-h-[200px] sm:min-h-[380px]" : "min-h-[200px] sm:min-h-[300px]")}>{logo}</div>
      <div className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Button kind="primary" icon={playing ? "pause" : "play"} className="h-11! w-24" aria-label={`${playing ? "Pause" : "Play"} the ${name}`} onClick={() => (playing ? player.current?.pause() : player.current?.play())}>{playing ? "Pause" : "Play"}</Button>
          <Button icon="rotate-left" className="h-11!" aria-label={`Replay the ${name}`} onClick={() => player.current?.replay()}>Replay</Button>
          {whole && <div className="brand-touch ml-auto max-sm:order-last max-sm:ml-0"><Segmented label="What it stands on" value={tone} options={[...GROUNDS]} onChange={setTone} /></div>}
          <span className={cx("text-ui tabular-nums text-fg-2", whole ? "max-sm:ml-auto" : "ml-auto")}>{(now / 1000).toFixed(2)} of {seconds(total)}</span>
        </div>
        <div className="mt-5 grid grid-cols-[88px_1fr] gap-x-3 sm:grid-cols-[104px_1fr]">
          <div aria-hidden="true" className="space-y-2.5 text-ui leading-5 text-fg-2">{rows.map((r) => <p key={r} className="whitespace-nowrap">{r}</p>)}</div>
          <div aria-hidden="true" className="relative space-y-2.5">
            {rows.map((r, row) => <div key={r} className="relative h-5 rounded-tiny bg-surface-2">{moves.filter((m) => m.row === row).map((m) => <span key={m.part} className="absolute inset-y-1 rounded-tiny bg-leaf/45" style={{ left: `${(m.at / total) * 100}%`, width: `${(m.for / total) * 100}%` }} />)}</div>)}
            <span className="absolute inset-y-0 w-px bg-fg" style={{ left: `${(now / total) * 100}%` }} />
          </div>
          <span className="self-center text-ui text-fg-2">Moment</span>
          <Slider label={`Moment in the ${name}`} value={Math.round(now)} max={total} onChange={(ms) => player.current?.seek(ms)} valueText={`${(now / 1000).toFixed(2)} seconds`} />
        </div>
      </div>
    </div>
  );
}

const CURVES = [{ name: "Arriving", curve: [0.23, 1, 0.32, 1] }, { name: "Moving", curve: [0.77, 0, 0.175, 1] }, { name: "Fading", curve: [0.2, 0, 0, 1] }] as const;
/** The product's three curves. They race each other when they come into view, and again when pressed. */
export function Curves() {
  const dots = useRef<(HTMLSpanElement | null)[]>([]), box = useRef<HTMLDivElement>(null);
  const run = () => dots.current.forEach((el, n) => { const w = el!.parentElement!.clientWidth - el!.offsetWidth; el!.animate([{ transform: "none" }, { transform: `translateX(${w}px)` }], { duration: 1100, easing: `cubic-bezier(${CURVES[n]!.curve})`, fill: "forwards" }); });
  useEffect(() => { if (matchMedia("(prefers-reduced-motion: reduce)").matches) return; const o = new IntersectionObserver(([e]) => { if (e!.isIntersecting) { run(); o.disconnect(); } }, { threshold: 0.8 }); o.observe(box.current!); return () => o.disconnect(); }, []);
  return (
    <div ref={box} className="rounded-panel border border-line-2 bg-surface p-4 sm:p-6">
      <ul className="space-y-5">
        {CURVES.map(({ name, curve: [a, b, c, d] }, n) => (
          <li key={name} className="grid grid-cols-[52px_1fr] items-center gap-4 sm:grid-cols-[72px_1fr]">
            <svg viewBox="-6 -10 112 122" aria-hidden="true" className="h-14 w-full sm:h-18"><path d="M0 100H100M0 0H100" stroke="var(--line-2)" /><path d={`M0 100C${a * 100} ${100 - b * 100} ${c * 100} ${100 - d * 100} 100 0`} fill="none" stroke="var(--leaf)" strokeWidth="6" strokeLinecap="round" /></svg>
            <div><p className="flex justify-between gap-3 text-[14px]"><span className="font-medium">{name}</span><code className="font-mono text-code text-fg-2">{[a, b, c, d].join(", ")}</code></p><div aria-hidden="true" className="mt-2 h-4 rounded-full bg-surface-2"><span ref={(e) => { dots.current[n] = e; }} className="block size-4 rounded-full bg-leaf" /></div></div>
          </li>
        ))}
      </ul>
      <Button icon="play" className="mt-5 h-11!" onClick={run}>Race them</Button>
    </div>
  );
}
