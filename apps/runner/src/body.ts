// The test as the worker saves it: everything but the visits, which are saved one by one. The cloud refuses a body over its limit,
// and a save it refuses would stop the test, so a body that is too big gives up the least needed parts first.
import { completed, cutUnits, memoryLine, signals, slimVisit, type Run, type Signals } from "@climbos/engine";
import { soundSignals } from "@climbos/cloud/agreement";
import { MOST_BODY } from "@climbos/cloud/sizes";

/** Characters or UTF-8 bytes, whichever is more, as the cloud counts them. */
const fits = (body: string) => body.length <= MOST_BODY && Buffer.byteLength(body, "utf8") <= MOST_BODY;

/**
 * The body to save. Too big, it first keeps only the second group's short fields (as a finished report does), then shortens the text
 * of the pages checked: to 1,500 characters, then to none. The report's findings, scores and quotes are never cut.
 */
export function bodyOf(r: Run): string {
  const { visits: _, ...rest } = r, whole = JSON.stringify({ ...rest, visits: [] });
  if (fits(whole)) return whole;
  const slim = { ...rest, visits: [], ...(rest.confirm ? { confirm: { ...rest.confirm, visits: rest.confirm.visits.map(slimVisit) } } : {}) };
  let body = JSON.stringify(slim);
  for (const most of [1500, 0]) {
    if (fits(body)) break;
    console.warn(`The test's body is too big to save; the text of its pages is cut to ${most} characters.`);
    body = JSON.stringify({ ...slim, ...(slim.audit ? { audit: { ...slim.audit, pages: slim.audit.pages.map((p) => ({ ...p, text: cutUnits(p.text, most) })) } } : {}) });
  }
  return body;
}

/** What the test's people did, to save with its report. Numbers that can't be right are left out and noted: they never cost a test its report. */
export function signalsOf(run: Run): { signals?: Signals } {
  try {
    const counted = signals(run);
    if (soundSignals(counted)) return { signals: counted };
    console.error("signals", run.id, JSON.stringify(counted));
  } catch (e) { console.error("signals", run.id, e instanceof Error ? e.message : e); }
  return {};
}

/**
 * What each person of a panel who finished will remember, sent once, with the save that ends the test. Nothing without a panel.
 * The second group isn't on the panel. A line that can't be written is left out and noted: it never costs a test its report.
 */
export function memoriesOf(run: Run, at = Date.now()): { memories?: { person: string; line: string }[] } {
  if (run.setup.remembers === undefined || !["finished", "interrupted", "failed"].includes(run.status)) return {};
  return { memories: completed(run).flatMap((v) => {
    try { const line = memoryLine(run, v, at); return line ? [{ person: v.persona.id, line }] : []; }
    catch (e) { console.error("memory", run.id, e instanceof Error ? e.message : e); return []; }
  }) };
}
