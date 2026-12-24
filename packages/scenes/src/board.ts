// A job site with no name: the results of a search, each post in full, and where its buttons end.
// The tested post is made of the same parts as the others and nothing but its address tells them apart.
import { BOARD, jobFace, jobLead, placeLine, readJob, textDoc, type Device, type DocBlock, type OtherJob, type Subject } from "@climbos/engine";
import { boardOf } from "./board-bank.ts";
import { doc, pageFile } from "./doc.ts";
import { visible } from "./doc-files.ts";
import { escape } from "./html.ts";
import type { Scene, SceneFile } from "./index.ts";

const CSS = `body{background:#f4f5f7}
.bar{background:#fff;border-bottom:1px solid #dfe1e6}
.bar a{display:block;max-width:760px;margin:0 auto;padding:12px 20px;font-size:15px;font-weight:600;text-decoration:none}
main{max-width:760px;margin:0 auto;padding:24px 20px 48px}
h1{margin:0 0 4px;font-size:24px;line-height:1.25}
.count{margin:0 0 16px;color:#5c6068;font-size:15px}
.jobs{list-style:none;margin:0;padding:0}
.jobs li{margin:0 0 12px}
.row{position:relative;padding:16px 18px;background:#fff;border:1px solid #dfe1e6;border-radius:10px}
/* The link is the title alone, which is what its heading reads, and it takes a click anywhere on its row. */
.job{color:inherit;text-decoration:none}
.job::after{content:"";position:absolute;inset:0;border-radius:10px}
.job:focus-visible{outline:2px solid transparent}
.job:focus-visible::after{outline:auto -webkit-focus-ring-color}
.row h2{margin:0 0 2px;font-size:18px;line-height:1.3;color:#1a5fd0}
.row p{margin:0;font-size:15px}
.row .place,.row .pay{color:#5c6068}
.row .sum{margin-top:8px;font-size:14px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.post{padding:24px;background:#fff;border:1px solid #dfe1e6;border-radius:10px}
.facts p{margin:0 0 2px}
.go{margin:16px 0 0}
.go a{margin:0 8px 0 0}
.btn.line{background:#fff;color:#1a5fd0;box-shadow:inset 0 0 0 1px #b8c4d9}
.words{margin-top:24px;padding-top:4px;border-top:1px solid #dfe1e6}
.words h2{margin:20px 0 6px;font-size:18px;line-height:1.3}
.words p{margin:12px 0}
.words ul{margin:8px 0;padding-inline-start:22px}
/* The list runs the way its words do. A line in another direction reads its own way, and stays beside its mark. */
.words li{margin:4px 0;unicode-bidi:plaintext;text-align:match-parent}
.note{color:#5c6068;font-size:14px}
@media(max-width:480px){main{padding:16px 12px 32px}.bar a{padding:12px}.row{padding:14px}.post{padding:18px 16px}h1{font-size:21px}.row .sum{display:block}}
`;
const HOURS = { full: "Full-time", part: "Part-time", contract: "Contract", "": "" } as const;
type Post = OtherJob & { path: string; hours: string };

/** What the posts around the tested one say of their hours, so it isn't the only one that does. When it says none, neither do they. */
const hoursOf = (j: OtherJob) => (/\bpart[- ]time\b/i.test(j.title) ? HOURS.part : /\b(?:contract|freelance|temporary)\b/i.test(j.title) ? HOURS.contract : HOURS.full);
const line = (name: string, words: string) => (visible(words) ? `<p class="${name}" dir="auto">${escape(words)}</p>` : "");
const bar = (inside: string) => `<nav aria-label="Job site" class="bar">${inside}</nav>`;

/** A post's words. Lines that follow each other as a list are one list. */
function wordsOf(blocks: DocBlock[]): string {
  let out = "", on = false;
  for (const b of blocks) {
    if (!("text" in b)) continue;
    if ((b.t === "li") !== on) { on = !on; out += on ? `<ul dir="auto">` : "</ul>"; }
    const tag = b.t === "h" ? "h2" : b.t;
    out += `<${tag}${on ? "" : ` dir="auto"`}>${escape(b.text).replace(/\n/g, "<br>")}</${tag}>`;
  }
  return on ? `${out}</ul>` : out;
}

/** The scene for a job post among others on a job site. `place` is its row in the list, from 1. Throws "unread" when the post has no words, so it never plays blank. */
export function boardScene(subject: Subject, _device: Device, place: number): Scene {
  const job = readJob(subject);
  if (!visible(job.text)) throw new Error("unread");
  const { jobs } = boardOf(subject), at = Math.min(Math.max(1, Math.floor(place) || 1), jobs.length + 1) - 1;
  const others = jobs.map((j, i): Post => ({ ...j, path: `${BOARD.other}${i + 1}`, hours: job.hours && hoursOf(j) }));
  const mine: Post = {
    ...jobFace(job), place: job.place, where: job.where,
    summary: jobLead(job.text, Math.max(...jobs.map((j) => j.summary.length))), body: job.text, path: BOARD.own, hours: HOURS[job.hours],
  };
  const all = [...others.slice(0, at), mine, ...others.slice(at)], files = new Map<string, SceneFile>();
  const row = (p: Post) => `<li><div class="row"><h2 dir="auto"><a class="job" href="${p.path}">${escape(p.title)}</a></h2><p class="co" dir="auto">${escape(p.company)}</p>${line("place", placeLine(p))}${line("pay", p.pay)}<p class="sum" dir="auto">${escape(p.summary)}</p></div></li>`;
  const stop = (title: string, says: string) => pageFile(doc(title, CSS, `<main class="done"><p>${escape(says)}</p><nav aria-label="Job site"><a class="btn" href="${BOARD.list}">Back to results</a></nav></main>`));
  for (const p of all) {
    const { sheets, total } = textDoc(p.body), go = `<p class="go"><a class="btn" href="${p.path}/apply">Apply</a><a class="btn line" href="${p.path}/save">Save</a></p>`;
    // The same two at the end, for the eye: a screen reader and the Tab key meet them once.
    const again = go.replace(">", ` aria-hidden="true">`).replaceAll("<a ", `<a tabindex="-1" `);
    files.set(p.path, pageFile(doc(`${p.title}, ${p.company}`, CSS, `${bar(`<a href="${BOARD.list}">Back to results</a>`)}<main><div class="post"><h1 dir="auto">${escape(p.title)}</h1><div class="facts"><p dir="auto"><a href="${p.path}/company">${escape(p.company)}</a></p>${line("place", placeLine(p))}${line("pay", p.pay)}${line("hours", p.hours)}</div>${go}<div class="words">${wordsOf(sheets.flatMap((s) => s.blocks))}${total > sheets.length ? `<p class="note">The rest of this post isn’t shown.</p>` : ""}</div>${again}</div></main>`)));
    files.set(`${p.path}/apply`, stop("Apply", "The study stops here. Count your application as started."));
    files.set(`${p.path}/save`, stop("Saved", "Saved."));
    files.set(`${p.path}/company`, stop(p.company, "The study stops here. There is no more to see about this company."));
  }
  const head = `Jobs for “${job.term}”`;
  return { html: doc(head, CSS, `${bar(`<a href="${BOARD.list}" aria-current="page">Jobs</a>`)}<main><h1 dir="auto">${escape(head)}</h1><p class="count">${all.length} jobs</p><ul class="jobs">${all.map(row).join("")}</ul></main>`), files, read: BOARD.own, message: ".post" };
}
