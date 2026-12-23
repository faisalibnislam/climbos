// Draws a post: the few kinds of Markdown our posts use, and the blocks we draw ourselves (steps, bars, climb, swap, check, note).
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { stairs } from "./stairs";

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
/** Links, bold and italic within a line. */
export function inline(text: string): ReactNode[] {
  return text.split(/(\[[^\]]+\]\([^)\s]+\)|\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g).map((s, i) => {
    const a = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(s);
    if (a) return a[2]!.startsWith("/") ? <Link key={i} href={a[2]!}>{inline(a[1]!)}</Link> : <a key={i} href={a[2]} rel="noopener">{inline(a[1]!)}</a>;
    if (/^\*\*.+\*\*$/.test(s)) return <strong key={i}>{inline(s.slice(2, -2))}</strong>;
    if (/^\*.+\*$/.test(s)) return <em key={i}>{s.slice(1, -1)}</em>;
    return s;
  });
}
const plain = (s: string) => s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*+/g, "");
const cells = (l: string) => l.split("|").map((c) => c.trim());

function Block({ kind, title, lines }: { kind: string; title: string; lines: string[] }) {
  const own = kind === "swap" ? /^(.*) \[(.+) \/ (.+)\]$/.exec(title) : null, [was, now] = own ? [own[2]!, own[3]!] : ["Before", "After"];
  if (own) title = own[1]!;
  const source = lines.find((l) => l.startsWith("Source:")), rows = lines.filter((l) => l.trim() && !l.startsWith("Source:")).map((l) => (kind === "check" || kind === "note" ? [l.replace(/^[-\d.]+\s+(?=\S)/, "")] : cells(l))), head = <figcaption>{inline(title)}</figcaption>, foot = source && <p className="from">{inline(source)}</p>;
  if (kind === "note") return <aside className="drawn note"><p className="name">{inline(title)}</p><p>{inline(lines.join(" "))}</p></aside>;
  if (kind === "steps") return <figure className="drawn steps">{head}<ol>{rows.map(([a, b], n) => <li key={n} style={{ "--n": n / Math.max(1, rows.length - 1) } as CSSProperties}><i aria-hidden="true">{n + 1}</i><b>{inline(a!)}</b><span>{inline(b ?? "")}</span></li>)}</ol>{foot}</figure>;
  if (kind === "check") return <figure className="drawn check">{head}<ul>{rows.map(([a], n) => <li key={n}><i aria-hidden="true"><svg viewBox="0 0 12 12"><path d="M2.5 6.4 5 8.9l4.6-5.4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></i><span>{inline(a!)}</span></li>)}</ul></figure>;
  if (kind === "swap") return <figure className={`drawn swap${own ? " plain" : ""}`}>{head}<ul>{rows.map(([a, b, c], n) => <li key={n}><p className="was"><small>{was}</small>{inline(a!)}</p><p className="now"><small>{now}</small>{inline(b ?? "")}</p>{c && <p className="why">{inline(c)}</p>}</li>)}</ul></figure>;
  const n = rows.map((r) => Number(r[1])), most = Math.max(...n, 1);
  if (kind === "bars") return <figure className="drawn bars">{head}<ul>{rows.map(([a, b, c], i) => <li key={i}><span>{inline(a!)}</span><i aria-hidden="true"><b style={{ width: `${(n[i]! / most) * 100}%` }} /></i><strong>{Number(b).toLocaleString("en-US")}</strong>{c && <small>{inline(c)}</small>}</li>)}</ul>{foot}</figure>;
  // A hillside that comes down as people drop out: each terrace is as high as the share still there.
  const w = 720, h = 250, high = (v: number) => 46 + (1 - v / most) * 128;
  return (
    <figure className="drawn climb">{head}
      <div className="land"><svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true"><path className="far" d={stairs(n.map((v, i) => [(i / n.length) * w + 26, high(v) - 20]), w, h)} /><path className="near" d={stairs(n.map((v, i) => [(i / n.length) * w, high(v)]), w, h)} /></svg>
        <ol style={{ "--of": rows.length } as CSSProperties}>{rows.map(([a, b], i) => <li key={i} style={{ paddingTop: `${high(n[i]!) + 12}px` }}><strong>{n[i]!.toLocaleString("en-US")}</strong><span>{inline(a!)}</span></li>)}</ol></div>{foot}
    </figure>
  );
}

export function parse(body: string) {
  const lines = body.split("\n"), out: ReactNode[] = [], parts: [string, string][] = [];
  for (let i = 0; i < lines.length; ) {
    const l = lines[i]!, take = (is: (s: string) => boolean) => { const got: string[] = []; while (i < lines.length && is(lines[i]!)) got.push(lines[i++]!); return got; };
    if (!l.trim()) { i++; continue; }
    const block = /^:::(\w+) (.+)$/.exec(l);
    if (block) { i++; const inside = take((s) => s.trim() !== ":::"); i++; out.push(<Block key={i} kind={block[1]!} title={block[2]!} lines={inside} />); continue; }
    const h = /^(##|###) (.+)$/.exec(l);
    if (h) { i++; const name = plain(h[2]!), id = slug(name); if (h[1] === "##") { parts.push([id, name]); out.push(<h2 key={i} id={id}>{inline(h[2]!)}</h2>); } else out.push(<h3 key={i} id={id}>{inline(h[2]!)}</h3>); continue; }
    if (l.startsWith("|")) { const t = take((s) => s.startsWith("|")).map((r) => cells(r.replace(/^\||\|$/g, ""))), [top, , ...rest] = t; out.push(<div key={i} className="wide" tabIndex={0} role="region" aria-label={top!.map(plain).filter(Boolean).join(", ")}><table><thead><tr>{top!.map((c, n) => <th key={n} scope="col">{inline(c)}</th>)}</tr></thead><tbody>{rest.map((r, k) => <tr key={k}>{r.map((c, n) => (n ? <td key={n}>{inline(c)}</td> : <th key={n} scope="row">{inline(c)}</th>))}</tr>)}</tbody></table></div>); continue; }
    if (l.startsWith(">")) { const q = take((s) => s.startsWith(">")).map((s) => s.replace(/^> ?/, "")).join("\n").split(/\n\s*\n/); out.push(<blockquote key={i}>{q.map((p, n) => <p key={n}>{inline(p.replace(/\n/g, " "))}</p>)}</blockquote>); continue; }
    const item = /^(-|\d+\.) /;
    if (item.test(l)) { const all: string[] = []; while (i < lines.length && (item.test(lines[i]!) || /^ {2,}\S/.test(lines[i]!))) { if (item.test(lines[i]!)) all.push(lines[i]!.replace(item, "")); else all[all.length - 1] += ` ${lines[i]!.trim()}`; i++; } const List = l.startsWith("-") ? "ul" : "ol"; out.push(<List key={i}>{all.map((t, n) => <li key={n}>{inline(t)}</li>)}</List>); continue; }
    out.push(<p key={i}>{inline(take((s) => Boolean(s.trim()) && !/^(:::|##|\||>|- |\d+\. )/.test(s)).join(" ") || lines[i++]!)}</p>);
  }
  return { out, parts };
}
