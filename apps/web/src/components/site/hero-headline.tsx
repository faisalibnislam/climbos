"use client";

import { typed, usePlayhead } from "./playhead";

/*
  The home hero: the headline types itself line by line, the last line brightest, while fragments of the work climbOS
  does type and fade at the edges. Each line's full text holds its space, so nothing moves while it types. With
  reduced motion everything is there at once and the edges stay still.
*/

const LINES = ["Search 137 million people.", "Cold outreach from your own inbox.", "Turn every reply into a deal."];
const LAST = "Outbound, in one Mac app.";
const CPS = 38;

// When each line starts typing: one after another, with a short beat between.
const STARTS = (() => {
  const all = [...LINES, LAST];
  const out: number[] = [];
  let at = 300;
  for (const line of all) {
    out.push(at);
    at += (line.length * 1000) / CPS + 260;
  }
  return out;
})();
const DONE = STARTS[STARTS.length - 1] + (LAST.length * 1000) / CPS;

export function HeroHeadline({ id }: { id: string }) {
  const { ref, t } = usePlayhead({ loop: DONE + 100, rest: DONE + 100, once: true });
  const all = [...LINES, LAST];
  const current = all.findIndex((l, i) => typed(l, t, STARTS[i], CPS).length < l.length);
  return (
    <div ref={ref}>
      <h1 id={id} aria-label={all.join(" ")} className="font-display text-site-display">
        {all.map((line, i) => {
          const shown = typed(line, t, STARTS[i], CPS);
          return (
            <span key={line} aria-hidden className={`relative block ${i === all.length - 1 ? "text-white" : "text-[#C1ED87]"}`}>
              <span className="invisible">{line}</span>
              <span className="absolute inset-0">
                {shown}
                {i === current && shown.length > 0 && <span className="ml-0.5 inline-block h-[0.8em] w-[0.06em] translate-y-[0.08em] bg-current" />}
              </span>
            </span>
          );
        })}
      </h1>
    </div>
  );
}

// The fragments at the edges: what people type into climbOS and what it answers.
const FRAGMENTS: { text: string; side: "left" | "right"; top: string; offset: string; start: number }[] = [
  { text: "dental practice owners in texas", side: "left", top: "14%", offset: "-2.5rem", start: 200 },
  { text: "Hi {{first_name}},", side: "right", top: "9%", offset: "1.5rem", start: 1400 },
  { text: "241 valid, 7 catch-all", side: "left", top: "40%", offset: "-1rem", start: 2600 },
  { text: "Approved. Sends Tue 9:00 AM", side: "right", top: "34%", offset: "-3rem", start: 3600 },
  { text: "Interested: send times for Thursday", side: "left", top: "68%", offset: "-4rem", start: 5000 },
  { text: "Which deals could close this month?", side: "right", top: "62%", offset: "-1.5rem", start: 6200 },
];
const LOOP = 11000;

export function HeroFragments() {
  const { ref, t } = usePlayhead({ loop: LOOP, rest: LOOP - 1 });
  return (
    <div ref={ref} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden font-mono text-[11px] leading-4 text-lime/45 max-lg:hidden">
      {FRAGMENTS.map((f) => {
        const end = f.start + (f.text.length * 1000) / 30;
        const fading = t > end + 2600;
        return (
          <span
            key={f.text}
            className={`absolute whitespace-pre transition-opacity duration-700 ${fading ? "opacity-0" : "opacity-100"}`}
            style={{ top: f.top, [f.side]: f.offset }}
          >
            {typed(f.text, t, f.start, 30)}
          </span>
        );
      })}
    </div>
  );
}
