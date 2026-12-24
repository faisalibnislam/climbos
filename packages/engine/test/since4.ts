// The recorded requests are from before engine 4. This undoes exactly what engine 4 changed on purpose, so the recordings still catch anything else.
const inside = (s: string) => JSON.stringify(s).slice(1, -1);
const words: [string | RegExp, string][] = [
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
