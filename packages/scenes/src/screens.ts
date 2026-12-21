// A prototype's uploaded screens, clicked through one by one. A click anywhere on a screen opens the next one, and nothing is drawn over or beside it:
// the picture starts at the page's top left corner, so a click on it is a click on the same point of the design.
import { isPicture, MOST_SCREENS, readScreens, SCREENS, type Device, type Subject } from "@climbos/engine";
import { doc, pageFile } from "./doc.ts";
import type { Scene, SceneFile } from "./index.ts";
import { shown } from "./picture.ts";

const CSS = `.screen{display:block;min-height:calc(100vh - 45px)}
.screen img{width:100%}
.under{display:flex;justify-content:center;gap:16px;height:45px;padding:12px;border-top:1px solid #e4e6ea;color:#5b6068;font-size:13px;line-height:20px}
`;
// A phone's screens on a computer keep about a phone's width, or one screen would be four windows tall.
const NARROW = ".screen img{max-width:430px;margin:0 auto}\n";

const pageNo = (f: SceneFile) => Number(/^page-(\d+)\.png$/.exec(f.name)?.[1]);
/** The pictures to click through, in the files' order, with a PDF's drawn pages in their own. climbOS drew those pages itself, so only their being there is checked. */
function screensOf(subject: Subject, files: SceneFile[]): SceneFile[] {
  return subject.files.flatMap((f) => (isPicture(f.mime)
    ? files.filter((x) => x.name === f.name && x.from === undefined && !x.late && shown(x)).slice(0, 1)
    : files.filter((x) => x.from === f.name && pageNo(x) > 0 && !x.late && x.bytes.length > 0).sort((a, b) => pageNo(a) - pageNo(b)))).slice(0, MOST_SCREENS);
}

export function screensScene(subject: Subject, files: SceneFile[], device: Device): Scene {
  const screens = screensOf(subject, files), title = subject.title.trim() || "Design", out = new Map<string, SceneFile>();
  const css = CSS + (device === "desktop" && readScreens(subject).device === "phone" ? NARROW : "");
  if (!screens.length) return { html: doc(title, css, `<main class="done"><p>No screen could be shown.</p></main>`), files: out, read: SCREENS.first };
  const at = (n: number) => (n === 1 ? SCREENS.first : `${SCREENS.screen}${n}`), last = screens.length;
  const pages = screens.map((file, i) => {
    const n = i + 1, src = `/f/s/${n}`;
    out.set(src, file);
    return doc(title, css, `<main><a class="screen" href="${n < last ? at(n + 1) : SCREENS.end}"><img src="${src}" alt="Screen ${n}"></a></main><footer class="under"><span>Screen ${n} of ${last}</span>${n > 1 ? `<a href="${at(n - 1)}">Back</a>` : ""}</footer>`);
  });
  pages.slice(1).forEach((html, i) => out.set(at(i + 2), pageFile(html)));
  out.set(SCREENS.end, pageFile(doc(title, css, `<main class="done"><p>That was the last screen of this design.</p><a class="btn" href="${at(last)}">Back</a></main>`)));
  return { html: pages[0]!, files: out, read: SCREENS.first };
}
