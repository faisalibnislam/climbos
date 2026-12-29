// Takes parts with a beginning and an end out of a stranger's text. A pattern such as /<style>[\s\S]*?<\/style>/ reads to the end of the text for every beginning that has no end, and a text can hold a hundred thousand of those.

/** Puts `by` in place of every part from what `open` finds (a global pattern) to what `close` finds next after it. A beginning without an end stays as it is, and its end is looked for once. */
export function cutOut(text: string, open: RegExp, close: (found: RegExpExecArray) => string, by = ""): string {
  const never = new Set<string>();
  let out = "", from = 0;
  open.lastIndex = 0;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    const end = close(m).toLowerCase();
    if (never.has(end)) continue;
    const find = new RegExp(end, "gi");
    find.lastIndex = open.lastIndex;
    if (!find.test(text)) { never.add(end); continue; }
    out += text.slice(from, m.index) + by;
    open.lastIndex = from = find.lastIndex;
  }
  open.lastIndex = 0;
  return out + text.slice(from);
}
/** Takes these elements out of a page whole, with what is inside them. */
export const withoutElements = (html: string, names: string, by = "") => cutOut(html, new RegExp(`<(${names})\\b`, "gi"), (m) => `</${m[1]}\\s*>`, by);
/** Takes the tags out. Nothing after the last ">" can be one, so that part isn't tried at every "<". */
export const withoutTags = (html: string, by = "") => { const end = html.lastIndexOf(">") + 1; return html.slice(0, end).replace(/<[^>]+>/g, by) + html.slice(end); };
