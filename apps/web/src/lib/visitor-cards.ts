// Visitors as printable cards: who they are, what they did and what they said. One self-contained web page, so it prints
// and opens anywhere. Everything from the test is escaped. Gender and income are left off, as everywhere a visitor is described.
import { byParts, countedIn, endTitle, faceOf, faceUrl, isComplete, leaveTitle, marksOf, namesFor, namedTo, neverReached, noticedAd, pagesSeen, reportWords, title, TRAIT_NAMES, TRAITS, type Run, type Setup, type Visit, whyMissing } from "@climbos/engine";

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** What the visitors were asked about, in the test's own words. `missed` is what is said of someone who never noticed it, for what may go unnoticed. */
export type Asked = { one: string; about: string; back: string; missed: string | null; /** The test, when its own words tell why someone left. */ setup?: Setup; /** The same test, which holds an AI assistant's answers. */ run?: Run };
const SITE: Asked = { one: "visitor", about: "Thought the site was for", back: "would return", missed: null };
export function askedOf(run?: Run): Asked {
  const w = run && reportWords(run);
  const counted = run && countedIn(run);
  if (run && counted) return { one: w!.one, about: marksOf(run)!.purpose, back: marksOf(run)!.again, missed: null, setup: run.setup, run };
  if (run && w?.parts) return { one: w.one, about: `Thought the ${w.thing} was about`, back: w.back, missed: null, setup: run.setup, run };
  if (!w || !(w.hides || w.scene)) return SITE;
  return { one: w.one, about: !w.hides ? `Thought the ${w.thing} was for` : w.it === "ad" ? "What the ad offers" : `What the ${w.it} was for`, back: w.back, missed: w.hides ? `Didn’t notice the ${w.it}.` : null, setup: run.setup, run };
}

/** What a card says, as data. */
export function cardOf(v: Visit, asked = SITE) {
  const p = v.persona, i = v.interview, of = asked.run?.visits.includes(v) ? asked.run : undefined, missed = i !== undefined && !noticedAd(v, of) ? of && namedTo(v, of) === false ? "The answer didn’t name it." : (asked.missed && neverReached(v) ? asked.missed.replace("Didn’t notice", "Left before reaching") : asked.missed) : null;
  return {
    name: p.name, about: `${p.age}, ${p.occupation}, ${p.country}`, device: of && byParts(of) ? "" : title("device", v.device), need: p.need === "none" ? "" : title("need", p.need), face: faceUrl(faceOf(p), 512),
    situation: v.situation, traits: TRAITS.map((t) => ({ name: TRAIT_NAMES[t], value: p[t] })),
    did: of && countedIn(of) && isComplete(v) ? `Answered ${v.steps.length} questions.` : of && byParts(of) && isComplete(v) ? `${{ reading: "Read", watching: "Saw", listening: "Heard" }[reportWords(of).doing as "reading"]} ${v.steps.filter((s) => s.part).length}${of.work ? ` of ${of.work.parts.length}` : ""} parts. Ended: ${endTitle(of, v).toLowerCase()}.` : isComplete(v) ? `${v.steps.length} ${v.steps.length === 1 ? "step" : "steps"} on ${pagesSeen(v)} ${pagesSeen(v) === 1 ? "page" : "pages"}. Left: ${(asked.setup ? leaveTitle(asked.setup, v.leaveReason) : title("leave", v.leaveReason)).toLowerCase()}.` : whyMissing(v) ? `Couldn’t take part. ${whyMissing(v)}.` : "Didn’t finish the visit.",
    task: i && i.task_outcome !== "not_applicable" ? title("task", i.task_outcome) : "",
    ratings: missed ?? (i ? of && namesFor(of) ? (([["clarity", "clarity"], ["ease", "ease"], ["trust", "trust"], ["again", "would_return"]] as const).map(([m, k], n) => { const t = namesFor(of)![m]; return `${n ? t[0]!.toLowerCase() + t.slice(1) : t} ${i[k]}`; }).join(", ") + ", out of 5") : `Clarity ${i.clarity}, ease ${i.ease}, trust ${i.trust}, ${asked.back} ${i.would_return}, out of 5` : ""),
    said: i ? [[asked.about, i.purpose], ["Best", i.best], ["Worst", i.worst], ["Would change", i.one_change]].filter(([, x]) => x) as [string, string][] : [],
  };
}

export function cardsHtml(visits: Visit[], site: string, asked = SITE) {
  const { one } = asked;
  const cards = visits.map((v) => {
    const c = cardOf(v, asked);
    return `<article><header><img src="${escape(c.face)}" alt="" width="72" height="72"><div><h2>${escape(c.name)}</h2><p>${escape(c.about)}</p><p>${escape([c.device, c.need].filter(Boolean).join(" · "))}</p></div></header>
${c.situation ? `<p class=sit>${escape(c.situation)}</p>` : ""}
<ul class=traits>${c.traits.map((t) => `<li><span>${escape(t.name)}</span><b style="--v:${Math.max(0, Math.min(100, t.value))}%"></b><i>${t.value}</i></li>`).join("")}</ul>
<h3>What they did</h3><p>${escape(c.did)}${c.task ? ` Task: ${escape(c.task.toLowerCase())}.` : ""}</p>${c.ratings ? `<p class=soft>${escape(c.ratings)}</p>` : ""}
${c.said.length ? `<h3>What they said</h3><dl>${c.said.map(([k, x]) => `<dt>${escape(k)}</dt><dd>${escape(x)}</dd>`).join("")}</dl>` : ""}</article>`;
  }).join("\n");
  return `<!doctype html><html lang=en><meta charset=utf-8><title>${escape(site)} ${one}s</title><meta name=viewport content="width=device-width,initial-scale=1">
<style>
body{font:14px/1.45 Inter,system-ui,-apple-system,sans-serif;color:#1d1d1b;margin:24px;background:#fff}
h1{font-size:20px;margin:0 0 4px}.note{color:#66665f;margin:0 0 20px}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:16px}
article{border:1px solid #d9d9d4;border-radius:12px;padding:16px;break-inside:avoid;page-break-inside:avoid}
header{display:flex;gap:12px;align-items:center}header img{border-radius:50%;background:#eef3e2;object-fit:cover}
h2{font-size:16px;margin:0}header p,.soft{margin:0;color:#66665f}.sit{margin:10px 0 0;color:#3d3d38}
h3{font-size:13px;margin:12px 0 4px}p{margin:0}
.traits{list-style:none;padding:0;margin:12px 0 0;display:grid;gap:3px}.traits li{display:grid;grid-template-columns:150px 1fr 28px;gap:8px;align-items:center;font-size:12px}
.traits b{height:6px;border-radius:3px;background:linear-gradient(90deg,#5a7a3a var(--v),#e6e6e0 var(--v))}.traits i{font-style:normal;text-align:right;font-variant-numeric:tabular-nums}
dl{margin:0}dt{font-size:12px;color:#66665f;margin-top:6px}dd{margin:0}
@media print{body{margin:0}main{grid-template-columns:1fr 1fr}}
</style>
<h1>${escape(site)}: ${visits.length === 1 ? `1 ${one}` : `${visits.length} ${one}s`}</h1>
<p class=note>These ${one}s are simulated by AI, and so are their pictures. What they did doesn’t predict what real people will do or buy.</p>
<main>${cards}</main></html>`;
}
