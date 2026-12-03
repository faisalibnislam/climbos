// The sequence editor's readable tokens (December audit #35). The stored text keeps its syntax,
// {{ first_name | there }} for a merge field with a fallback and {a|b} for words that vary between people;
// the editor shows each one as a chip ("First name, or “there”", "One of: Hi / Hello") and writes the
// same syntax back. Splitting and joining never change a character: joinSegments(splitTokens(t)) === t.

export type Segment =
  | { kind: "text"; raw: string }
  | { kind: "merge"; raw: string; name: string; fallback: string | null }
  | { kind: "spin"; raw: string; options: string[] };

export const VARIABLE_LABEL: Record<string, string> = {
  first_name: "First name",
  last_name: "Last name",
  full_name: "Full name",
  company: "Company",
  title: "Job title",
  website: "Website",
  city: "City",
  first_line: "Personal first line (AI)",
};

// The same patterns the sender uses: @climbos/leads/outreach's TOKEN and @climbos/outreach's SPIN
// (innermost {a|b} groups that are not part of a {{ variable }}).
const MERGE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\|\s*([^{}]*?)\s*)?\}\}/y;
const SPIN = /\{([^{}]*\|[^{}]*)\}/y;

/** Splits a subject or message into plain text, merge fields and word choices. */
export function splitTokens(text: string): Segment[] {
  const out: Segment[] = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ kind: "text", raw: buf });
    buf = "";
  };
  let i = 0;
  while (i < text.length) {
    if (text[i] === "{") {
      MERGE.lastIndex = i;
      const m = MERGE.exec(text);
      if (m) {
        flush();
        out.push({ kind: "merge", raw: m[0], name: m[1]!, fallback: m[2] === undefined ? null : m[2] });
        i += m[0].length;
        continue;
      }
      SPIN.lastIndex = i;
      const s = text[i - 1] === "{" ? null : SPIN.exec(text);
      if (s && text[i + s[0].length] !== "}") {
        flush();
        out.push({ kind: "spin", raw: s[0], options: s[1]!.split("|") });
        i += s[0].length;
        continue;
      }
    }
    buf += text[i];
    i += 1;
  }
  flush();
  return out;
}

export const joinSegments = (segs: Segment[]) => segs.map((s) => s.raw).join("");

/** The merge field's syntax, with its fallback when there is one. */
export const mergeRaw = (name: string, fallback: string | null) => (fallback && fallback.trim() ? `{{${name}|${fallback.trim().replace(/[{}|]/g, "")}}}` : `{{${name}}}`);

/** A word choice's syntax: at least two options, without the characters that would break it. */
export const spinRaw = (options: string[]) => {
  const clean = options.map((o) => o.replace(/[{}|]/g, ""));
  return `{${(clean.length >= 2 ? clean : [...clean, ""]).join("|")}}`;
};

/** What a chip says. */
export function tokenLabel(seg: Segment): string {
  if (seg.kind === "merge") {
    const name = VARIABLE_LABEL[seg.name] ?? seg.name;
    return seg.fallback ? `${name}, or “${seg.fallback}”` : name;
  }
  if (seg.kind === "spin") return `One of: ${seg.options.map((o) => (o.trim() ? o.trim() : "(nothing)")).join(" / ")}`;
  return seg.raw;
}

/** True when some plain text holds syntax that should be a chip (typed or pasted by hand). */
export const hasTokens = (text: string) => splitTokens(text).some((s) => s.kind !== "text");
