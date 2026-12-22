// Pieces of a company's writing, one support exchange and an AI assistant's answer, as sheets of paper. All of it is somebody's words, some from
// the open web: it stays text, and what looks like a link keeps only its words.
import { exchangesOf, PIECES, piecesOf, readAsk, type Asked, type DocBlock, type DocSheet, type Subject } from "@climbos/engine";
import { visible } from "./doc-files.ts";

const h = (text: string, level: 1 | 2 = 1): DocBlock => ({ t: "h", level, text });
/** The paragraphs of a text, which are apart by an empty line. Lines within one stay lines. */
const paragraphs = (text: string): DocBlock[] => text.split(/\r\n?|\n/).join("\n").split(/\n[^\S\n]*\n/).map((p) => p.trim()).filter(visible).map((p) => ({ t: "p", text: p }));
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

/** Words without the marks an assistant writes them with. A star between figures and a line inside a name stay. */
const unmarked = (text: string) => text
  .replace(/!?\[([^\]]*)\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, "$1").replace(/\*\*|`/g, "")
  .replace(/(?<![\p{L}\p{N}_])__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])/gu, "$1").replace(/(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\p{L}\p{N}*])/gu, "$1").replace(/(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]*[^\s_])_(?![\p{L}\p{N}_])/gu, "$1").trim();
const ITEM = /^(?:[-*•+]|\d{1,2}[.)])\s+(?=\S)/, HEADING = /^#{1,6}\s+(.*?)\s*#*$/, RULE = /^(?:-{3,}|\*{3,}|_{3,}|`{3,}\w*)$/, ROW = /^\|(.+)\|$/;
/** What an assistant wrote, as paragraphs, headings, list items and tables. */
function answerBlocks(text: string): DocBlock[] {
  const out: DocBlock[] = [];
  let on: string[] = [], table: string[][] | null = null;
  const end = () => { if (on.length) out.push({ t: "p", text: on.join("\n") }); if (table?.length) out.push({ t: "table", rows: table }); on = []; table = null; };
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw.trim().replace(/^(?:>\s*)+/, ""), heading = HEADING.exec(line), row = ROW.exec(line);
    if (row) {
      if (!table) { end(); table = []; }
      const cells = row[1]!.split("|").map((c) => c.trim());
      if (!cells.every((c) => /^:?-+:?$/.test(c))) table.push(cells.map(unmarked));
      continue;
    }
    if (table || !visible(line) || RULE.test(line) || heading || ITEM.test(line)) end();
    if (!visible(line) || RULE.test(line)) continue;
    const words = unmarked(heading ? heading[1]! : line.replace(ITEM, ""));
    if (!visible(words)) continue;
    if (heading) out.push(h(words, 2));
    else if (ITEM.test(line)) out.push({ t: "li", text: words });
    else on.push(words);
  }
  end();
  return out;
}

/** The sheets of a kind that has no file to show. `turn` is which support exchange this reader gets, from 0, and `asked` what the assistant answered them. */
export function sheetsFor(subject: Subject, o: { turn?: number; asked?: Asked } = {}): DocSheet[] {
  const text = subject.text ?? "";
  if (subject.type === "brandVoice") {
    // The title is a heading of its own: a piece called "Home" may start with "Home delivery", and readers name the pieces by their titles.
    return piecesOf(text).slice(0, PIECES.most).map((p) => { const blocks = paragraphs(p.text), first = blocks[0]; return { title: p.title, blocks: [h(p.title), ...(first?.t === "p" && same(first.text, p.title) ? blocks.slice(1) : blocks)] }; });
  }
  if (subject.type === "support") {
    const all = exchangesOf(text), one = all[o.turn ?? 0] ?? all[0];
    return one ? [{ title: "", blocks: [h("You wrote"), ...paragraphs(one.asked), h("The reply"), ...paragraphs(one.reply)] }] : [];
  }
  const { asked } = o, { category } = readAsk(subject);
  // The audit looks at no one's answer, so it is told only what the answers are about.
  if (!asked) return [{ title: visible(category) ? `Answers about ${category}` : "Answers", blocks: [{ t: "p", text: "Each buyer gets their own answer." }] }];
  const sources = asked.sources.map((s) => (visible(s.title) ? `${s.title.trim()}${visible(s.host) ? ` (${s.host.trim()})` : ""}` : s.host.trim())).filter(visible);
  return [{ title: "", blocks: [h("You asked"), ...paragraphs(asked.question), h("The answer"), ...answerBlocks(asked.answer), ...(sources.length ? [h("Sources"), ...sources.map((t): DocBlock => ({ t: "li", text: t }))] : [])] }];
}
