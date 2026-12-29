// Parts of the report on a made-up work, drawn by the engine's own report code. Links into a report that isn't there become plain words, and a table that slides can be reached with the keyboard.
import { choicesTable, colorsOn, faceUrl, figureCss, figures, scorecard, stayingFigure, type FaceSource, type Run } from "@climbos/engine";
import { Grade } from "@/ui/kit";
import { cx } from "../look";
import visits from "../visits.json";
import { still } from "./film";
import { readersOf, sampleRun, type SampleId } from "./samples";

/** The six have their pictures on the site itself. */
const face: FaceSource = (id) => visits.find((v) => v.face.includes(id))?.face ?? faceUrl(id);
const cut = (html: string, ...ids: string[]) => { const all = html.split(/(?=<section )/), style = html.match(/<style>.*?<\/style>/gs)?.join("") ?? ""; return style + ids.map((id) => { const s = all.find((x) => x.startsWith(`<section id="${id}"`)); if (!s) throw new Error(`The report has no part called ${id}.`); return s.slice(0, s.indexOf("</section>") + 10); }).join(""); };
const DRAWN: Record<SampleId, (r: Run) => string> = {
  film: (r) => stayingFigure(r, face, false, false, (name) => (name.startsWith("film-") ? still(Number(name.slice(5))) : undefined)), song: (r) => stayingFigure(r, face), novel: (r) => stayingFigure(r, face),
  cv: (r) => cut(figures(r, false, face), "fix-these-first", "would-they-ask-this-person-to-talk", "how-recruiters-rated-it"), speech: (r) => stayingFigure(r, face), message: (r) => cut(figures(r, false, face), "fix-these-first", "would-they-do-what-it-asks", "how-readers-rated-it"),
  shelf: (r) => cut(figures(r, false, face), "what-they-looked-at-and-took", "for-and-against-yours"), prices: (r) => cut(figures(r, false, face), "what-they-would-pay"), battle: choicesTable,
};
export function sample(which: SampleId): { html: string; run: Run } {
  const run = sampleRun(which);
  return { run, html: DRAWN[which](run).replace(/<a href="#[^"]*"[^>]*>(.*?)<\/a>/gs, "<span>$1</span>").replaceAll("<div class=rf-scroll ", '<div class="rf-scroll overflow-x-auto" ') };
}
const CSS = `${colorsOn(".rf-made")}.rf-made{color-scheme:light;background:var(--bg)}${figureCss}.rf-made .rf-block{margin-top:0}.rf-made .rf-block+.rf-block{margin-top:40px}.rf-made .rf-lists-of{display:grid}/* These lines are links in a report. */.rf-made .rf-list li>span{display:grid;grid-template-columns:auto minmax(0,1fr) 64px;gap:12px;align-items:center;padding:13px 0}
/* A frame on a phone is narrower than a report ever is. */
@media(max-width:560px){.rf-made .rf-share>i{width:42px}.rf-made .rf-everypart :is(th,td){padding-right:10px;overflow-wrap:normal}.rf-made .rf-shelf th:first-child{min-width:6.2em}.rf-made .rf-shelf th[scope=col]{font-size:12px}.rf-made .rf-under span:nth-child(even):not(:last-child){visibility:hidden}.rf-made .rf-stills{height:30px}.rf-made .rf-stay{padding-inline:40px 14px}}`;
export const SampleStyle = () => <style dangerouslySetInnerHTML={{ __html: CSS }} />;
/** One such part in a frame, under the first lines of its report: the verdict, and the grade where such a test has one. */
export function Sample({ which, className }: { which: SampleId; className?: string }) {
  const { html, run } = sample(which), card = scorecard(run), a = run.analysis!, name = run.setup.subject?.title ?? "Four tea shops";
  return (
    <figure aria-label={`Part of the report on “${name}”, which we made up`} className={cx("window overflow-hidden text-fg", className)}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-line-2 p-4 sm:px-8 sm:py-6">{card && <Grade letter={card.letter} size={52} />}<div className="min-w-0 flex-1 basis-[15rem]"><p className="font-display text-[22px] leading-7 text-balance sm:text-[26px] sm:leading-8">{a.headline}</p><p className="mt-1 text-ui text-fg-2">{name}, {run.visits.length} simulated {readersOf(run)}{card && `, ${Math.round(card.overall)} of 100`}. An example we made up.</p></div></div>
      <div className="rf-made p-4 sm:p-8"><div className="rf" dangerouslySetInnerHTML={{ __html: html }} /></div>
    </figure>
  );
}
