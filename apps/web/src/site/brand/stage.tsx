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
      <div ref={box} className={cx("grid place-items-center border-b border-line-2", tone === "dark" ? "bg-ink" : "bg-surface", whole ? "min-h-[200px] sm:min-h-[300px]" : "min-h-[200px] sm:min-h-[300px]")}>{logo}</div>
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
