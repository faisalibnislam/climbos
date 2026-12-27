"use client";
// The stage a drawn picture plays on. It waits until somebody can see it, plays once in about five seconds and stays as it ended, and can be played again. Without motion it stands finished from the start.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/ui/kit";
import { cx } from "../look";

/** Holds the picture back while another one is shown in its place. */
export const Waiting = createContext(false);
/** `alt` says all of it in words, since the picture itself is hidden from screen readers. `notes` are what people say, and stay readable. */
export function Stage({ alt, className, back, children, notes }: { alt: string; className?: string; back: ReactNode; children: ReactNode; notes?: ReactNode }) {
  const wait = useContext(Waiting), box = useRef<HTMLElement>(null), [seen, setSeen] = useState(false), [round, setRound] = useState(0), [over, setOver] = useState(false);
  useEffect(() => {
    const o = new IntersectionObserver(([e]) => { if (e!.isIntersecting) { setSeen(true); o.disconnect(); } }, { threshold: 0.35 });
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  return (
    <figure ref={box} aria-label={alt} className={cx("stage relative flex flex-1 flex-col justify-center overflow-clip rounded-panel p-4 pb-17! sm:p-10 lg:px-14 lg:py-12", (!seen || wait) && "still", className)}>
      {back}
      {/* Playing it again draws it anew, which starts every part of it from the beginning. */}
      <div key={round} className="relative [container-type:inline-size]" onAnimationEnd={(e) => { if (e.animationName === "stage-end") setOver(true); }}><div aria-hidden="true">{children}</div>{notes}<i className="stage-end" /></div>
      <button type="button" aria-label="Play the picture again" onClick={() => { setOver(false); setRound(round + 1); }} className={cx("absolute bottom-3 right-3 grid size-11 place-items-center rounded-control bg-white/85 text-lime-ink shadow-xs transition-opacity hover:bg-white motion-reduce:hidden", !over && "invisible opacity-0")}><Icon name="rotate-left" size={14} /></button>
    </figure>
  );
}
