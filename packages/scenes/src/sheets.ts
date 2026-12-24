// Pieces of a company's writing, one support exchange and an AI assistant's answer, as sheets of paper. All of it is somebody's words, some from
// the open web: it stays text, and what looks like a link keeps only its words.
import { exchangesOf, MIXED, pieceOrder, PIECES, piecesOf, readAsk, type Asked, type DocBlock, type DocSheet, type Subject } from "@climbos/engine";
import { visible } from "./doc-files.ts";

const h = (text: string, level: 1 | 2 = 1): DocBlock => ({ t: "h", level, text });
/** The paragraphs of a text, which are apart by an empty line. Lines within one stay lines. */
const paragraphs = (text: string): DocBlock[] => text.split(/\r\n?|\n/).join("\n").split(/\n[^\S\n]*\n/).map((p) => p.trim()).filter(visible).map((p) => ({ t: "p", text: p }));
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

/** Words without the marks an assistant writes them with. A star between figures and a line inside a name stay. */
const unmarked = (text: string) => text
  .replace(/!?\[([^\]]*)\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, "$1").replace(/\*\*|`/g, "")
  .replace(/(?<![\p{L}\p{N}_])__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])/gu, "$1").replace(/(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\p{L}\p{N}*])/gu, "$1").replace(/(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]*[^\s_])_(?![\p{L}\p{N}_])/gu, "$1").trim();
const ITEM = /^(?:[-*•+]|(\d{1,2}[.)]))\s+(?=\S)/, HEADING = /^#{1,6}\s+(.*?)\s*#*$/, RULE = /^(?:-{3,}|\*{3,}|_{3,}|`{3,}\w*)$/, ROW = /^\|(.+)\|$/;
/** The line under a table's first row, with or without the outer bars. */
const UNDER_HEAD = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?$/, BAR = /(?<!\\)\|/;
/**
 * What an assistant wrote, as paragraphs, headings, list items and tables. A numbered list is a paragraph of lines that keep their numbers, as the
 * order is part of the answer. What stands under a point stays with it, after a dash, so it never looks like a point of its own.
 */
function answerBlocks(text: string): DocBlock[] {
  const out: DocBlock[] = [];
  /** The list being read: how far its points are from the edge, whether they have numbers, and whether an empty line came last. */
  let on: string[] = [], table: string[][] | null = null, list: { edge: number; numbered: boolean; gap: boolean } | null = null;
  const end = () => { if (on.length) out.push({ t: "p", text: on.join("\n") }); if (table?.length) out.push({ t: "table", rows: table }); on = []; table = null; list = null; };
  /** One more line for the point that was read last. */
  const add = (words: string) => { const last = out.at(-1); if (!list!.numbered && last?.t === "li") last.text += `\n${words}`; else on.push(words); list!.gap = false; };
  const lines = text.split(/\r\n?|\n/).map((raw) => raw.replace(/^\s*(?:>\s?)+/, "").replaceAll("\t", "    "));
  lines.forEach((raw, i) => {
    const line = raw.trim(), edge = raw.search(/\S/);
    if (!visible(line)) { if (list) list.gap = true; else end(); return; }
    if (ROW.test(line) || (BAR.test(line) && (table || UNDER_HEAD.test(lines[i + 1]?.trim() ?? "")))) {
      if (!table) { end(); table = []; }
      const cells = line.replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(BAR).map((c) => c.trim().replaceAll("\\|", "|"));
      if (!cells.every((c) => /^:?-+:?$/.test(c))) table.push(cells.map(unmarked));
      return;
    }
    const heading = HEADING.exec(line), item = heading ? null : ITEM.exec(line), number = item?.[1];
    if (table || heading || RULE.test(line)) end();
    if (RULE.test(line)) return;
    const words = unmarked(heading ? heading[1]! : line.slice(item?.[0].length ?? 0));
    if (!visible(words)) return;
    const numbered = number ? `${number} ${words}` : words, inside = list && (edge >= list.edge + 2 || (list.numbered && !list.gap && !number));
    if (heading) out.push(h(words, 2));
    else if (inside) add(item ? `– ${numbered}` : words);
    else if (item) {
      // A list that starts again at 1 is another list.
      if (number && list?.numbered && !(list.gap && parseInt(number) === 1)) { list.edge = Math.min(list.edge, edge); add(numbered); return; }
      end(); list = { edge, numbered: !!number, gap: false };
      if (number) on.push(numbered); else out.push({ t: "li", text: words });
    } else { if (list) end(); on.push(words); }
  });
  end();
  return out;
}

/** The sheets of a kind that has no file to show. `turn` is which support exchange this reader gets, from 0, or which of the test's people reads a brand voice test's pieces, each in an order of their own, and `asked` what the assistant answered them. */
export function sheetsFor(subject: Subject, o: { turn?: number; asked?: Asked } = {}): DocSheet[] {
  const text = subject.text ?? "";
  if (subject.type === "brandVoice") {
    // The title is a heading of its own: a piece called "Home" may start with "Home delivery", and readers name the pieces by their titles.
    const all = piecesOf(text).slice(0, PIECES.most), order = pieceOrder(all.length, subject.fields.order === MIXED.order ? o.turn ?? 0 : 0);
    return order.map((n) => all[n]!).map((p) => { const blocks = paragraphs(p.text), first = blocks[0]; return { title: p.title, blocks: [h(p.title), ...(first?.t === "p" && same(first.text, p.title) ? blocks.slice(1) : blocks)] }; });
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
