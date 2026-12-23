"use client";
// One coded screen with what visitors said about it, each note tied to the words it is about.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { cx } from "./look";
import { Hill, type Tone } from "./hill";
import { Note } from "./mock/people";
import { SCENES, Screen, type Mark, type SceneId } from "./mock/screens";
export type { SceneId };

const TONE: Record<SceneId, Tone> = { website: "lime", inbox: "dawn", email: "mist", "search-ad": "lime", "social-post": "mist", deck: "dawn", "app-listing": "lime", "ai-answer": "mist" };
/** `first` is for the one at the top of a page, which doesn't wait to be scrolled to. */
export function Thoughts({ id, first = false, wait = false, className }: { id: SceneId; first?: boolean; /** Holds the notes back while another screen is shown in its place. */ wait?: boolean; className?: string }) {
  const { bar, alt, pins } = SCENES[id], box = useRef<HTMLElement>(null), [seen, setSeen] = useState(first);
  useEffect(() => {
    if (first) return;
    const o = new IntersectionObserver(([e]) => { if (e!.isIntersecting) { setSeen(true); o.disconnect(); } }, { threshold: 0.3 });
    o.observe(box.current!);
    return () => o.disconnect();
  }, [first]);
  const mark: Mark = (on, words) => {
    const n = pins.findIndex((p) => p.on === on), p = pins[n];
    return p ? <span className={cx("mark", p.mood)} style={{ "--go": p.go ?? 40 } as CSSProperties}>{words}<span className={cx("note pin", p.side)} style={{ animationDelay: `${350 + n * 500}ms` }}><Note name={p.who} say={p.say} /></span></span> : words;
  };
  return (
    <figure ref={box} aria-label={alt} className={cx("relative overflow-clip rounded-panel p-4 sm:p-10 lg:px-24 lg:py-14", (!seen || wait) && "still", className)}>
      <Hill tone={TONE[id]} />
      <div className="relative [container-type:inline-size]">
      <div aria-hidden="true" className="window"><div className="bar"><i /><i /><i /><span>{bar}</span></div><div className="mock fluid relative"><div>{/* The sizes hang on this element. */}<Screen id={id} mark={mark} /></div></div></div>
      <ul className="mt-3 grid gap-2.5 @min-[760px]:sr-only">{pins.map((p) => <li key={p.say}><Note name={p.who} say={p.say} className="lifted" /></li>)}</ul>
      </div>
    </figure>
  );
}
