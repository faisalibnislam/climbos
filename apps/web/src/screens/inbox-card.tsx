// What readers of an email did in the inbox, at the top of its overview. Counted from the pages they stood on.
import { completed, INBOX_OTHERS, inboxActs, inboxSummary, kindOf, type Run } from "@climbos/engine";
import { plural } from "@/lib/format";
import { Tip } from "@/ui/kit";
import { Badge } from "./visitors";

/** What they did, out of everyone who finished, and the faces of who opened it in the order they did. The hero above says what simulated readers can't tell. Nothing for a test without an inbox. */
export function InboxCard({ run }: { run: Run }) {
  const s = inboxSummary(run), kind = kindOf(run.setup);
  if (!s || !s.readers) return null;
  // Unsubscribing has its own tile: it never counts as a clicked link.
  const tiles: [string, number][] = [["Opened it", s.opened], ["Left it unopened", s.readers - s.opened], ["Replied", s.replied], ["Clicked a link", s.clicked], ["Deleted it", s.deleted], ["Unsubscribed", s.unsubscribed], ["Reported spam", s.spam], ...(s.drafted > s.replied ? [["Began a reply and left it", s.drafted - s.replied] as [string, number]] : [])];
  const openers = completed(run).flatMap((v) => { const at = inboxActs(v).openedAt; return at === null ? [] : [{ v, at }]; }).sort((a, b) => a.at - b.at);
  return (
    <section className="mt-10 flex min-w-0 flex-col gap-3">
      <div><h2 className="text-section-title">In the inbox</h2><p className="text-meta text-fg-2">{plural(s.readers, kind.reader)} saw it among {INBOX_OTHERS} other emails.</p></div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {tiles.map(([label, n]) => (
          <div key={label} className="flex min-w-0 flex-col gap-1.5 rounded-card border border-line-2 p-4">
            <dt className="truncate text-meta text-fg-2">{label}</dt>
            <dd className="text-figure tabular-nums">{n}<span className="text-meta text-fg-2"> of {s.readers}</span></dd>
          </div>
        ))}
      </dl>
      {openers.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="text-meta text-fg-2">Who opened it, first to last</p>
          <ul className="flex flex-wrap gap-1.5">{openers.map(({ v }) => <li key={v.id}><Tip text={v.persona.name}><span className="inline-flex"><Badge person={v.persona} size={28} /><span className="sr-only">{v.persona.name}</span></span></Tip></li>)}</ul>
        </div>
      )}
    </section>
  );
}
