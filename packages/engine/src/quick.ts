// A quick check on one page: what three visitors made of the site, and what to fix first.
import { badge, block, escapeHtml as e, mark, portrait, reportWords, seenNote, seenTag, type FaceSource } from "./figures.ts";
import { namedTo, neverReached, noticedAd, unnoticed } from "./ad.ts";
import { endTitle, byParts } from "./staying.ts";
import { stopsPart } from "./stops.ts";
import { completed, title, type Run } from "./types.ts";

export function quickFigures(run: Run, from?: FaceSource) {
  const a = run.analysis, done = completed(run), n = done.length, w = reportWords(run);
  if (!a || !n) return "";
  const who = done.map((v) => {
    const p = v.persona, i = v.interview!, got = a.understood.includes(v.id), missed = w.hides && !noticedAd(v, run);
    return `<li><div class=rf-who>${portrait(p, from, "rf-small-face")}<p><b>${e(p.name)}</b><small>${p.age}, ${e(p.occupation)}${byParts(run) ? "" : `, ${e(title("device", v.device).toLowerCase())}`}</small></p></div><blockquote>“${e(i.worst || i.purpose)}”</blockquote><p>${mark(missed ? "mid" : got ? "good" : "bad")} ${missed ? namedTo(v, run) === false ? "The answer didn’t name it" : `${neverReached(v) ? "Left before reaching" : "Didn’t notice"} the ${w.it}` : w.hides ? `${got ? "Could" : "Couldn’t"} say what the ${w.it} ${w.it === "ad" ? "offers" : "was for"}` : w.parts ? `${got ? "Could" : "Couldn’t"} say what the ${w.thing} is about` : got ? `Understood what the ${w.thing} is for` : `Didn’t understand what the ${w.thing} is for`}</p>${missed ? "" : `<dl>${([["Clear", i.clarity], ["Easy", i.ease], ["Trust", i.trust]] as const).map(([k, x]) => `<div><dt>${k}</dt><dd>${x}<small> of 5</small></dd></div>`).join("")}</dl>`}<p class=rf-left><small>Left: ${e(endTitle(run, v).toLowerCase())}</small></p></li>`;
  }).join("");
  const top = a.findings.slice(0, 3), more = a.findings.length - top.length;
  // Findings without proof moved aside when the report was written. Older quick checks have none, so they read as before.
  const asked = a.unsure?.length ?? 0, ask = asked ? `<p class=rf-note>${asked} more ${asked === 1 ? "needs" : "need"} a full test to confirm.</p>` : "";
  const fixes = top.length ? `<ol>${top.map((f, i) => `<li>${badge(f, i)}<div><b>${e(f.title)}</b><p>${e(f.recommendation)}</p><small>${f.visitors.length} of ${n} ${reportWords(run).many}, ${f.effort} fix${seenTag(run, f) && ` · ${seenTag(run, f)}`}</small></div></li>`).join("")}</ol>${more > 0 ? `<p class=rf-note>${more} smaller ${more === 1 ? "problem was" : "problems were"} noticed too. A full test shows how many ${w.hides || w.parts ? w.many : "visitors"} run into them.</p>` : ""}${ask}` : asked ? `<p>Nothing was sure enough to fix yet.</p>${ask}` : "<p>No problems stood out.</p>";
  const good = a.strengths[0], few = unnoticed(run);
  return `${block("What they made of it", w.middle ?? "", `<ul>${who}</ul>`, "rf-quick")}${block("Fix these first", seenNote(run) ?? "", few ? `<p><b>${e(few.advice)}</b></p>${top.length ? fixes : ""}` : fixes, "rf-quick rf-fixes")}${stopsPart(run, from)}${good ? block("Keep this", "", `<p>${mark("good")} <b>${e(good.title)}.</b> ${e(good.detail)}</p>`, "rf-quick") : ""}`;
}
