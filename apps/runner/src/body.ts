// The test as the worker saves it: everything but the visits, which are saved one by one. The cloud refuses a body over its limit,
// and a save it refuses would stop the test, so a body that is too big gives up the least needed parts first.
import { slimVisit, type Run } from "@climbos/engine";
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
    body = JSON.stringify({ ...slim, ...(slim.audit ? { audit: { ...slim.audit, pages: slim.audit.pages.map((p) => ({ ...p, text: p.text.slice(0, most) })) } } : {}) });
  }
  return body;
}
