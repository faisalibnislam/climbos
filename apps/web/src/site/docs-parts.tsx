// What the pages of the developer documentation are built of.
export const Code = ({ children, label }: { children: string; label: string }) => <pre tabIndex={0} aria-label={label} className="theme-dark mt-4 overflow-x-auto rounded-card bg-[#171f13] p-5 font-mono text-[12.5px] leading-[20px] text-fg">{children}</pre>;
export const C = ({ children }: { children: React.ReactNode }) => <code className="rounded-tiny bg-hover px-1 py-0.5 font-mono text-[0.9em]">{children}</code>;
export const P = ({ children }: { children: React.ReactNode }) => <p className="mt-3 text-body text-fg-2 [&_code]:text-fg">{children}</p>;
export function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return <section id={id} className="scroll-mt-6 border-t border-line-2 pb-14 pt-9"><h2 className="font-display text-site-headline">{title}</h2>{children}</section>;
}
export function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="mt-5 overflow-x-auto" tabIndex={0} role="region" aria-label="Table"><table className="w-full min-w-[34rem] text-left text-ui">
      <thead><tr className="border-b border-line-2 text-fg-2">{head.map((h) => <th key={h} scope="col" className="py-2 pr-4 font-normal">{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, n) => <tr key={n} className="border-b border-line align-top">{r.map((c, i) => <td key={i} className={i ? "py-2.5 pr-4 text-fg-2 [&_code]:text-fg" : "whitespace-nowrap py-2.5 pr-6"}>{c}</td>)}</tr>)}</tbody>
    </table></div>
  );
}
