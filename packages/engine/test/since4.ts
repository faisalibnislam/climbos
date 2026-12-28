// The recorded requests are from before engine 4. This undoes exactly what engines 4, 6, 7, 9 and 10 changed on purpose, so the recordings still catch anything else.
import { closingAsks, firstAsk, text } from "../src/index.ts";

const inside = (s: string) => JSON.stringify(s).slice(1, -1);
const words: [string | RegExp, string][] = [
  [inside(`\n\n${firstAsk}`), ""], [inside(closingAsks(undefined)), ""], [`,"expects":${JSON.stringify({ type: "string", description: text.site.expects })}`, ""],
  [`,${JSON.stringify(text.site.interview).slice(1, -1)}`, ""], [Object.keys(text.site.interview).map((k) => `,"${k}"`).join(""), ""],
  [/- When they make up their mind to get, .*?say so and go\.\\n/g, ""],
  [/- Say what this person would think\. They owe .*?say that just as plainly\.\\n/g, inside('- Say what this person would think, whether good, bad or indifferent. Don\'t be kind to the site and don\'t hunt for faults. "It\'s fine" is a useful answer.\n')],
  ["Count that step as done, not the whole visit: they can still leave without what they came for.", "Count it as done."],
  [". Only someone who got what they came for picks satisfied or task_done. Someone who leaves with an important question open picks what put them off", ""],
  ["Rate what they found, not what they hope comes later. The middle of each scale is a normal answer, and more than that has to be earned.", "The middle of each scale is a normal answer."],
  [/They come as strangers\. .*?order or sign up\. (?=Everyone|Vary)/g, ""],
  ["Everyone has a reason of their own to look at it.", "Vary how strong the need is. For some people the site should be only loosely relevant, and one or two should be there by mistake."],
  [/ Frame of mind: \w+\./g, ""],
  [inside("The one thing they would change, or 'Nothing'"), inside("The one thing they would change")],
  [inside("The feature's name, word for word as listed"), inside("The feature's name, exactly as listed")],
  [", but everyone has a reason of their own to look at it.", ", and one or two should be there by mistake."],
  [/- What the study did to every visit.*?from real visitors is good\.\\n/g, ""],
  [/- A \w[\w ]*'s own slip isn't a problem of the .*?several did the same\.\\n/g, ""],
  [/- Say whose doing it was\. .*?something the study did\.\\n/g, ""],
  [/,"cause":\{[^{}]*\}/g, ""], [/,"check":\{"type":"string","enum":[^{}]*\}/g, ""], [/"required":\["cause",(?:"check",)?/g, '"required":['],
  [/,?\{"type":"text","text":"FAILED CHECKS\\n[^"]*(?:\\"[^"]*)*"\}/g, ""],
];
/** A request as an engine before 4 would have made it. `main` names the features that were marked as primary. */
export function asBefore(request: unknown, main: string[] = []): unknown {
  let s = JSON.stringify(request);
  for (const [now, then] of words) s = s.replaceAll(now as string, then);
  s = s.replace(/\\nThe main ones: [^\\]*/g, "");
  for (const name of main) s = s.replaceAll(`\\n- ${inside(name)}\\n`, `\\n- ${inside(name)} (primary)\\n`);
  return JSON.parse(s) as unknown;
}
