// What searchers did on the results page of a search ad test, at the top of its overview, and which of the ad's words they were shown.
import { adNotes, adSummary, ENOUGH_SAW, headlineTable, kindOf, type Run } from "@climbos/engine";
import { plural } from "@/lib/format";
import { cx } from "@/ui/kit";

const head = "border-b border-line-2 pb-2 text-meta font-medium text-fg-2";

/** Four numbers out of everyone who finished, then each headline and description. The hero above says what simulated searchers can't tell. Nothing for a test without a results page. */
export function AdCard({ run }: { run: Run }) {
  const s = adSummary(run), kind = kindOf(run.setup);
  if (!s || !s.searchers) return null;
  const notes = adNotes(run), rows = headlineTable(run);
  const tiles: [string, number][] = [["Clicked your ad", s.clicked], ["Clicked a competitor’s ad", s.competitor], ["Clicked another result", s.organic], ["Searched again", s.searchedAgain]];
  const parts = ([["Headlines", "headline"], ["Descriptions", "description"]] as const).map(([name, part]) => ({ name, rows: rows.filter((r) => r.part === part) })).filter((p) => p.rows.length);
  return (
    <section className="mt-10 flex min-w-0 flex-col gap-3">
      <div><h2 className="text-section-title">On the results page</h2><p className="text-meta text-fg-2">Shown to {plural(s.searchers, kind.reader)}, among other ads and results.{notes.place && ` ${notes.place}`}</p></div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map(([label, n]) => (
          <div key={label} className="flex min-w-0 flex-col gap-1.5 rounded-card border border-line-2 p-4">
            <dt className="text-meta text-fg-2">{label}</dt>
            <dd className="mt-auto text-figure tabular-nums">{n}<span className="text-meta text-fg-2"> of {s.searchers}</span></dd>
          </div>
        ))}
      </dl>
      {parts.length > 0 && (
        <div className="rounded-card border border-line-2 p-4">
          <table className="w-full tabular-nums">
            {parts.map((p, i) => (
              <tbody key={p.name}>
                <tr>{[p.name, "Shown to", "Clicked"].map((h, n) => <th key={h} scope="col" className={cx(head, i > 0 && "pt-5", n ? "whitespace-nowrap pl-4.5 text-right" : "text-left")}>{h}</th>)}</tr>
                {p.rows.map((r) => (
                  <tr key={r.text} className={cx("align-top [&>td]:pt-2", r.shown < ENOUGH_SAW && "text-fg-2")}>
                    <td className="[overflow-wrap:anywhere]"><bdi>{r.text}</bdi>{r.shown < ENOUGH_SAW && <span className="block text-meta text-fg-2">Too few saw it to say</span>}</td>
                    <td className="pl-4.5 text-right">{r.shown}</td>
                    <td className="pl-4.5 text-right">{r.clicked}</td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
      {notes.missed && <p className="text-meta text-fg-2">{notes.missed}</p>}
      {notes.language && <p className="text-meta text-fg-2">{notes.language}</p>}
      {notes.blockers && <p className="text-meta text-fg-2">{notes.blockers}</p>}
    </section>
  );
}
